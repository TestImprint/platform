import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const tenant = randomUUID();
const providerHost = "login.microsoftonline.com";
const provider = "https://" + providerHost + "/" + tenant;
const issuer = provider + "/v2.0";
const clientId = randomUUID();
const clientSecret = randomUUID();
const oidc = {
  name: "Example Entra", kind: "oidc", domains: ["Example.Test"],
  issuerUrl: issuer, clientId, clientSecret,
};

// Keep DNS and HTTPS entirely in-process, including the pinned-IP transport.
// The application runs its real discovery, PKCE, state and signature checks.
async function fakeProvider({ google = false, overrides = {} } = {}) {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const kid = randomUUID();
  const jwk = { ...await exportJWK(publicKey), kid, use: "sig", alg: "RS256" };
  const metadata = {
    issuer: google ? "https://accounts.google.com" : issuer,
    authorization_endpoint: google ? "https://accounts.google.com/o/oauth2/v2/auth" : provider + "/oauth2/v2.0/authorize",
    token_endpoint: google ? "https://oauth2.googleapis.com/token" : provider + "/oauth2/v2.0/token",
    jwks_uri: google ? "https://www.googleapis.com/oauth2/v3/certs" : provider + "/discovery/v2.0/keys",
    response_types_supported: ["code"],
    subject_types_supported: ["pairwise"],
    id_token_signing_alg_values_supported: ["RS256"],
    token_endpoint_auth_methods_supported: ["client_secret_post"],
    ...overrides,
  };
  const codes = new Map();
  const address = "93.184.216.34";
  const hosts = google ? ["accounts.google.com", "oauth2.googleapis.com", "www.googleapis.com"] : [providerHost];
  mock.method(dns, "lookup", async hostname => {
    assert(hosts.includes(hostname), "Unexpected DNS lookup");
    return [{ address, family: 4 }];
  });
  mock.method(globalThis, "fetch", () => assert.fail("Unexpected direct fetch"));
  mock.method(https, "request", (options, receive) => {
    assert.equal(options.hostname, address);
    assert(hosts.includes(options.servername), "Unexpected HTTPS endpoint");
    const request = new PassThrough();
    request.setTimeout = () => request;
    request.on("finish", async () => {
      try {
        const url = "https://" + options.servername + options.path;
        const json = await respond(url, options.method, request.read()?.toString());
        const response = new PassThrough();
        response.headers = { "content-type": "application/json" };
        response.statusCode = 200;
        receive(response);
        response.end(JSON.stringify(json));
      } catch (error) {
        request.destroy(error);
      }
    });
    return request;
  });
  syncBuiltinESMExports();

  async function respond(url, method, body) {
    if (url === metadata.issuer + "/.well-known/openid-configuration") return metadata;
    if (url === metadata.jwks_uri) return { keys: [jwk] };
    assert.equal(url, metadata.token_endpoint);
    assert.equal(method, "POST");
    const params = new URLSearchParams(body);
    const code = params.get("code");
    const grant = codes.get(code);
    assert(grant && codes.delete(code), "Invalid or reused authorization code");
    assert.equal(params.get("grant_type"), "authorization_code");
    assert.equal(params.get("client_id"), clientId);
    assert(params.get("client_secret") === clientSecret, "Unexpected OIDC client secret");
    assert.equal(params.get("redirect_uri"), grant.redirectUri);
    const challenge = createHash("sha256").update(params.get("code_verifier")).digest("base64url");
    assert.equal(challenge, grant.challenge);
    const { wrongKey, ...claims } = grant.claims;
    const signingKey = wrongKey ? (await generateKeyPair("RS256")).privateKey : privateKey;
    const token = await new SignJWT({ nonce: grant.nonce, tid: tenant, ...claims })
      .setProtectedHeader({ alg: "RS256", kid }).setIssuer(metadata.issuer).setAudience(clientId)
      .setIssuedAt().setExpirationTime("5m").sign(signingKey);
    return { token_type: "Bearer", access_token: randomUUID(), expires_in: 300, id_token: token };
  }

  return (location, callbackUrl, claims) => {
    const url = new URL(location);
    assert.equal(url.origin + url.pathname, metadata.authorization_endpoint);
    const params = url.searchParams;
    assert.equal(params.get("client_id"), clientId);
    assert.equal(params.get("response_type"), "code");
    assert.equal(params.get("redirect_uri"), callbackUrl);
    assert.equal(params.get("code_challenge_method"), "S256");
    assert(!params.has("client_secret"));
    for (const key of ["state", "nonce", "code_challenge"]) assert(params.get(key), key);
    const code = randomUUID();
    codes.set(code, {
      claims, redirectUri: callbackUrl, nonce: params.get("nonce"), challenge: params.get("code_challenge"),
    });
    return callbackUrl + "?" + new URLSearchParams({ code, state: params.get("state") });
  };
}

export { fakeProvider, issuer, provider, oidc };
