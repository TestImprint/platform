import { createHash, randomUUID } from "node:crypto";
import { prisma } from "./db";
import { encryptSecret, decryptSecret } from "./secret-crypto";
import { notificationEvent } from "./events/redact";
import type { EventPayload } from "./events/emitter";

export function integrationEventKey(workspaceId: string, payload: EventPayload) {
  return `${workspaceId}:${payload.event}:${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`;
}
export async function enqueueIntegration(workspaceId: string, destinationId: string, payload: EventPayload) {
  const integration = await prisma.integration.findFirst({ where: { id: destinationId, workspaceId, enabled: true }, select: { id: true } });
  if (!integration) return;
  const eventKey = integrationEventKey(workspaceId, payload);
  return prisma.integrationOutbox.upsert({ where: { eventKey_destinationId: { eventKey, destinationId } }, create: { workspaceId, destinationId, eventKey, payload: encryptSecret(JSON.stringify(notificationEvent(payload))) }, update: {} });
}
export async function drainIntegrationOutbox(now = new Date(), maximum = 25) {
  const rows = await prisma.integrationOutbox.findMany({ where: { OR: [{ status: "pending", nextAttemptAt: { lte: now } }, { status: "delivering", leaseExpiresAt: { lte: now } }] }, orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], take: maximum });
  let delivered = 0;
  const deadline = Date.now() + 10000;
  let cursor = 0;
  const consume = async () => { while (cursor < rows.length && Date.now() < deadline) {
    const row = rows[cursor++];
    const token = randomUUID();
    const owned = await prisma.integrationOutbox.updateMany({ where: { id: row.id, status: row.status, claimToken: row.claimToken, updatedAt: row.updatedAt }, data: { status: "delivering", claimToken: token, leaseExpiresAt: new Date(now.getTime() + 60_000), attempts: { increment: 1 } } });
    if (!owned.count) continue;
    let success = false, lastError: string | null = null;
    try {
      const integration = await prisma.integration.findFirst({ where: { id: row.destinationId, workspaceId: row.workspaceId, enabled: true } });
      if (!integration) throw new Error("Destination is disabled or no longer exists.");
      // Existing queued and replayed events may predate notification redaction.
      const payload = notificationEvent(JSON.parse(decryptSecret(row.payload)) as EventPayload);
      if (integration.type === "github-app") {
        const { completeGitHubAppCheck } = await import("./github-app");
        await completeGitHubAppCheck(integration, payload);
        success = true;
      } else {
        const { deliver } = await import("./events/emitter");
        const result = await deliver(integration, payload, row.id);
        success = result.ok; lastError = result.ok ? null : `Delivery failed${result.statusCode ? ` (HTTP ${result.statusCode})` : ""}.`;
      }
    } catch { lastError = "Destination delivery failed. Check its configuration and delivery history."; }
    const attempts = row.attempts + 1;
    await prisma.integrationOutbox.updateMany({ where: { id: row.id, status: "delivering", claimToken: token }, data: { status: success ? "delivered" : attempts >= 8 ? "dead" : "pending", claimToken: null, leaseExpiresAt: null, lastError, deliveredAt: success ? new Date() : null, nextAttemptAt: new Date(now.getTime() + Math.min(3_600_000, 1000 * 2 ** attempts)) } });
    if (success) delivered++;
  } };
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, consume));
  return { examined: rows.length, delivered };
}
