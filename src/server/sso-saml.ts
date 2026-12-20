import { directoryGroups } from "./studio/directory";
import { randomBytes } from "node:crypto";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import type { SsoConnection } from "@prisma/client";
import { DOMParser } from "@xmldom/xmldom";
import { hashOpaqueToken } from "./connector-auth";
import { getSafely, validateOutboundUrl } from "./outbound-http";
import { SSO_TTL_MS, type SsoIdentity, type SsoTransaction } from "./sso-state";

const metadataNs = "urn:oasis:names:tc:SAML:2.0:metadata";
const assertionNs = "urn:oasis:names:tc:SAML:2.0:assertion";
const signatureNs = "http://www.w3.org/2000/09/xmldsig#";
const redirectBinding = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";

function parseXml(xml: string) {
  const fail = () => { throw new Error("Malformed SAML XML."); };
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) fail();
  const document = new DOMParser({ errorHandler: fail }).parseFromString(xml, "application/xml");
  if (!document.documentElement) fail();
  return document.documentElement;
}

async function samlSettings(connection: SsoConnection) {
  let { entryPoint, certificate } = connection;
  let entityId: string | null = null;
  if (connection.metadataUrl) {
    if (new URL(connection.metadataUrl).protocol !== "https:") throw new Error("HTTPS required.");
    const response = await getSafely(connection.metadataUrl, { responseLimit: 1_000_000, timeoutMs: 8_000 });
    if (!response.ok) throw new Error("SAML metadata unavailable.");
    const root = parseXml(response.body);
    const idps = root.getElementsByTagNameNS(metadataNs, "IDPSSODescriptor");
    entityId = root.getAttribute("entityID");
    if (root.localName !== "EntityDescriptor" || root.namespaceURI !== metadataNs ||
        !entityId || idps.length !== 1) throw new Error("Invalid SAML entity.");
    const services = Array.from(idps[0].getElementsByTagNameNS(metadataNs, "SingleSignOnService"));
    entryPoint ||= services.find(s => s.getAttribute("Binding") === redirectBinding)?.getAttribute("Location") ?? null;
    const keys = Array.from(idps[0].getElementsByTagNameNS(metadataNs, "KeyDescriptor"));
    const key = keys.find(k => !k.getAttribute("use") || k.getAttribute("use") === "signing");
    certificate ||= key?.getElementsByTagNameNS(signatureNs, "X509Certificate")[0]?.textContent?.replace(/\s+/g, "") ?? null;
  }
  if (!certificate || !entryPoint || new URL(entryPoint).protocol !== "https:") {
    throw new Error("SAML settings are incomplete.");
  }
  await validateOutboundUrl(entryPoint);
  return { entityId, entryPoint, certificate: certificate.replace(/\\n/g, "\n") };
}

export async function samlClient(
  connection: SsoConnection,
  callbackUrl: string,
  pending?: SsoTransaction["saml"],
) {
  const settings = await samlSettings(connection);
  const settingsHash = hashOpaqueToken(JSON.stringify(settings));
  if (pending && pending.settingsHash !== settingsHash) throw new Error("SAML settings changed.");
  const request = pending ?? {
    id: `_${randomBytes(24).toString("hex")}`, instant: new Date().toISOString(), settingsHash,
  };
  const issuer = new URL("metadata", callbackUrl).href;
  // The transaction is atomically consumed in Redis or locally. Expose
  // only its own request ID to node-saml, never a shared tenant-wide cache.
  const client = new SAML({
    callbackUrl,
    issuer,
    audience: issuer,
    entryPoint: settings.entryPoint,
    idpCert: settings.certificate,
    generateUniqueId: () => request.id,
    validateInResponseTo: ValidateInResponseTo.always,
    cacheProvider: {
      async saveAsync(key, value) { return key === request.id ? { value, createdAt: Date.now() } : null; },
      async getAsync(key) { return key === request.id ? request.instant : null; },
      async removeAsync(key) { return key === request.id ? request.instant : null; },
    },
    requestIdExpirationPeriodMs: SSO_TTL_MS,
    maxAssertionAgeMs: SSO_TTL_MS,
    acceptedClockSkewMs: 60_000,
    signatureAlgorithm: "sha256",
    wantAuthnResponseSigned: true,
    wantAssertionsSigned: true,
    disableRequestedAuthnContext: true,
    identifierFormat: null,
  });
  return { client, request, entityId: settings.entityId };
}

export async function verifySaml(
  connection: SsoConnection,
  callbackUrl: string,
  pending: NonNullable<SsoTransaction["saml"]>,
  response: string,
): Promise<SsoIdentity> {
  if (!response || response.length > 1_000_000) throw new Error("Invalid SAML response.");
  const root = parseXml(Buffer.from(response, "base64").toString("utf8"));
  if (root.localName !== "Response" || root.namespaceURI !== "urn:oasis:names:tc:SAML:2.0:protocol" ||
      root.getAttribute("Destination") !== callbackUrl) throw new Error("Invalid SAML destination.");
  const { client, entityId } = await samlClient(connection, callbackUrl, pending);
  const { profile } = await client.validatePostResponseAsync({ SAMLResponse: response });
  const signed = profile?.getAssertionXml?.();
  if (!profile || !signed || !profile.issuer || (entityId && profile.issuer !== entityId)) {
    throw new Error("Invalid SAML issuer.");
  }
  const assertion = parseXml(signed);
  const issuers = assertion.getElementsByTagNameNS(assertionNs, "Issuer");
  if (issuers.length !== 1 || issuers[0].textContent !== profile.issuer ||
      assertion.getElementsByTagNameNS(assertionNs, "AuthnStatement").length !== 1) {
    throw new Error("Missing SAML authentication statement.");
  }
  const names = assertion.getElementsByTagNameNS(assertionNs, "NameID");
  const subjects = assertion.getElementsByTagNameNS(assertionNs, "SubjectConfirmation");
  const confirmations = assertion.getElementsByTagNameNS(assertionNs, "SubjectConfirmationData");
  if (names.length !== 1 || !profile.nameID || profile.nameID !== names[0].textContent ||
      profile.nameIDFormat?.endsWith(":transient") || confirmations.length !== 1 ||
      subjects.length !== 1 || confirmations[0].parentNode !== subjects[0] ||
      subjects[0].getAttribute("Method") !== "urn:oasis:names:tc:SAML:2.0:cm:bearer" ||
      confirmations[0].getAttribute("InResponseTo") !== pending.id ||
      confirmations[0].getAttribute("Recipient") !== callbackUrl ||
      !confirmations[0].getAttribute("NotOnOrAfter")) throw new Error("Invalid SAML subject.");
  const email = profile.email || profile.mail || profile["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"];
  if (typeof email !== "string") throw new Error("Missing SAML email.");
  return {
    email: email.trim().toLowerCase(),
    groups: directoryGroups(profile.groups ?? profile["http://schemas.microsoft.com/ws/2008/06/identity/claims/groups"]),
    name: typeof profile.displayName === "string" ? profile.displayName.trim().slice(0, 120) : undefined,
    subjectHash: hashOpaqueToken(JSON.stringify(["saml", pending.settingsHash, profile.issuer, profile.nameIDFormat, profile.nameID])),
  };
}
