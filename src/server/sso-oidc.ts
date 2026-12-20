import { directoryGroups } from "./studio/directory";
import type { SsoConnection } from "@prisma/client";
import * as oidc from "openid-client";
import { hashOpaqueToken } from "./connector-auth";
import { isHosted } from "./deployment";
import { getSafely, postJsonSafely, validateOutboundUrl } from "./outbound-http";
import { decryptSecret } from "./secret-crypto";
import { hostedSsoProvider } from "./sso-hosted";
import type { SsoIdentity, SsoTransaction } from "./sso-state";

const guid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

// Discovery, token exchange and key retrieval must all use the same pinned
// DNS transport, including URLs returned by discovery.
const fetchProvider: oidc.CustomFetch = async (url, request) => {
  if (new URL(url).protocol !== "https:") throw new Error("HTTPS required.");
  const options = { headers: request.headers, responseLimit: 1_000_000, timeoutMs: 8_000 };
  const response = request.method === "GET"
    ? await getSafely(url, options)
    : await postJsonSafely(url, String(request.body), options);
  if (!response.ok || response.url !== new URL(url).href) throw new Error("OIDC endpoint failed.");
  return new Response(response.body, { headers: { "Content-Type": "application/json" } });
};

export async function oidcClient(connection: SsoConnection) {
  if (!connection.issuerUrl || !connection.clientId || !connection.clientSecretEncrypted) {
    throw new Error("Incomplete OIDC connection.");
  }
  const hostedProvider = isHosted() ? hostedSsoProvider(connection) : null;
  if (isHosted() && !hostedProvider) throw new Error("Unsupported provider.");
  const issuer = new URL(connection.issuerUrl);
  if (issuer.protocol !== "https:" || issuer.search || issuer.hash || issuer.pathname.includes("/.well-known/")) {
    throw new Error("Invalid issuer.");
  }
  // Do not permit the Microsoft common/organizations/consumers authorities.
  if (issuer.hostname === "login.microsoftonline.com") {
    const tenant = issuer.pathname.split("/")[1];
    if (!guid.test(tenant) || issuer.href !== `https://login.microsoftonline.com/${tenant}/v2.0`) {
      throw new Error("Tenant-specific Microsoft issuer required.");
    }
  }
  const client = await oidc.discovery(issuer, connection.clientId, decryptSecret(connection.clientSecretEncrypted), undefined, {
    [oidc.customFetch]: fetchProvider,
    execute: [oidc.enableNonRepudiationChecks],
    timeout: 8,
  });
  const metadata = client.serverMetadata();
  if (new URL(metadata.issuer).href !== issuer.href || !metadata.authorization_endpoint ||
      !metadata.token_endpoint || !metadata.jwks_uri) throw new Error("Incomplete OIDC metadata.");
  const endpoints = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri];
  const origins = hostedProvider === "google"
    ? [issuer.origin, "https://oauth2.googleapis.com", "https://www.googleapis.com"]
    : [issuer.origin, issuer.origin, issuer.origin];
  for (const [index, endpoint] of endpoints.entries()) {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || (hostedProvider && url.origin !== origins[index])) {
      throw new Error("Unexpected provider endpoint.");
    }
  }
  await validateOutboundUrl(metadata.authorization_endpoint);
  return client;
}

export async function verifyOidc(
  connection: SsoConnection,
  transaction: SsoTransaction,
  callback: URL,
  state: string,
): Promise<SsoIdentity> {
  if (!transaction.verifier || !transaction.nonce) throw new Error("Missing authorization state.");
  const client = await oidcClient(connection);
  const tokens = await oidc.authorizationCodeGrant(client, callback, {
    pkceCodeVerifier: transaction.verifier,
    expectedState: state,
    expectedNonce: transaction.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims?.sub || typeof claims.sub !== "string" || claims.iss !== client.serverMetadata().issuer) {
    throw new Error("Missing subject.");
  }
  const subject = [connection.kind, connection.clientId, claims.iss, claims.sub];
  let email = claims.email;
  if (new URL(claims.iss).hostname === "login.microsoftonline.com") {
    // Tenant-specific Entra v2 tokens typically omit email_verified. The
    // address is only a match constraint. It is never used as the subject.
    if (claims.email_verified === false || typeof claims.tid !== "string" || !guid.test(claims.tid) ||
        claims.iss !== `https://login.microsoftonline.com/${claims.tid}/v2.0` ||
        typeof claims.oid !== "string" || !guid.test(claims.oid)) throw new Error("Invalid tenant identity.");
    subject.push(claims.tid, claims.oid);
    email ??= claims.preferred_username;
  } else if (claims.email_verified !== true) {
    throw new Error("An explicitly verified email is required.");
  }
  if (typeof email !== "string") throw new Error("Missing email.");
  if (isHosted() && hostedSsoProvider(connection) === "google" &&
      (typeof claims.hd !== "string" || claims.hd.toLowerCase() !== email.split("@")[1]?.toLowerCase())) {
    throw new Error("Use a managed Google Workspace account.");
  }
  return {
    email: email.trim().toLowerCase(),
    groups: directoryGroups(claims.groups),
    name: typeof claims.name === "string" ? claims.name.trim().slice(0, 120) : undefined,
    subjectHash: hashOpaqueToken(JSON.stringify(subject)),
  };
}
