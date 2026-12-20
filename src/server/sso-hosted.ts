import { prisma } from "./db";

// Hosted teams may configure their own client, never a signing authority or
// outbound host. Match canonical issuers before making any discovery request.
const entra = /^https:\/\/login\.microsoftonline\.com\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/v2\.0$/;
const microsoftConsumers = "9188040d-6c67-4c5b-b112-36a304b66dad";

export function hostedSsoProvider(connection: { kind: string; issuerUrl?: string | null }) {
  if (connection.kind !== "oidc" || !connection.issuerUrl) return null;
  if (connection.issuerUrl === "https://accounts.google.com") return "google";
  const tenant = connection.issuerUrl.match(entra)?.[1];
  return tenant && tenant !== microsoftConsumers ? "entra" : null;
}

// Reconnecting the same identity creates a fresh link. A previously issued
// cookie must remain invalid even if the member later rejoins the workspace.
export const hostedSsoVersion = (updatedAt: Date, linkId: string) => updatedAt.toISOString() + "/" + linkId;

// A customer-managed login must never gain authority over another workspace.
// Recheck on every use, including after removal, a second membership, account
// unlinking, or any connection change while a signed cookie is still valid.
export async function validHostedSsoSession(
  userId: string, workspaceId: unknown, connectionId: unknown, version: unknown,
) {
  if (typeof workspaceId !== "string" || typeof connectionId !== "string" || typeof version !== "string") return false;
  const linkId = version.split("/")[1];
  if (!linkId) return false;
  const connection = await prisma.ssoConnection.findFirst({
    where: {
      id: connectionId, workspaceId, enabled: true, lastTestedAt: { not: null },
      workspace: { members: { some: {
        userId,
        user: {
          memberships: { none: { workspaceId: { not: workspaceId } } },
          accounts: { some: { id: linkId, type: "sso", provider: "sso:" + connectionId } },
        },
      } } },
    },
    select: { kind: true, issuerUrl: true, updatedAt: true },
  });
  return !!connection && !!hostedSsoProvider(connection) && hostedSsoVersion(connection.updatedAt, linkId) === version;
}
