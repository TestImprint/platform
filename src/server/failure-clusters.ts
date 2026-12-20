import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

function normalizeFailurePart(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[a-f0-9]{16,}/g, "<hash>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

export function failureFingerprint(input: {
  flowId: string;
  action?: string | null;
  selector?: string | null;
  errorMessage?: string | null;
  category?: string | null;
}): string {
  return createHash("sha256")
    .update(
      [
        input.flowId,
        normalizeFailurePart(input.category),
        normalizeFailurePart(input.action),
        normalizeFailurePart(input.selector),
        normalizeFailurePart(input.errorMessage),
      ].join("\n"),
    )
    .digest("hex");
}

// Runner diagnostics may contain addresses, headers or credentials. Only
// publish known classifications in the inbox, never the raw diagnostics.
function executionReason(metrics: string) {
  let diagnostic: unknown;
  try { diagnostic = JSON.parse(metrics)?.executionError; } catch { /* legacy metrics */ }
  const message = typeof diagnostic === "string" ? diagnostic : "";
  if (/lease expired during quality/.test(message)) return "Result processing interrupted";
  if (/Worker repeatedly stopped/.test(message)) return "Worker stopped during execution";
  if (/lease expired/.test(message)) return "Runner disconnected";
  if (/runner adapter/.test(message)) return "Runner unavailable";
  if (/test data/i.test(message)) return "Test data unavailable";
  return "Execution failed without a failed step";
}

// Call inside the same transaction as the terminal state change. Never
// increment twice when recovery encounters an already clustered result.
export async function attachFailure(
  db: Prisma.TransactionClient,
  id: string,
  failure?: { title: string; signature: string; category: string },
) {
  const run = await db.run.findFirst({
    where: { id, failureClusterId: null },
    select: { workspaceId: true, flowId: true, flow: { select: { name: true } }, metrics: true },
  });
  if (!run) return;
  const now = new Date();
  const reason = executionReason(run.metrics);
  const { signature, title, category } = failure ?? {
    signature: failureFingerprint({ flowId: run.flowId, category: "execution", errorMessage: reason }),
    title: `${reason} · ${run.flow.name}`.slice(0, 160),
    category: "execution",
  };
  const cluster = await db.failureCluster.upsert({
    where: {
      workspaceId_signature: { workspaceId: run.workspaceId, signature },
    },
    update: {
      occurrences: { increment: 1 },
      lastSeenAt: now,
      category: category,
      title,
    },
    create: {
      workspaceId: run.workspaceId,
      signature,
      category: category,
      title,
    },
  });
  if (cluster.status === "resolved") {
    await db.failureCluster.updateMany({
      where: { id: cluster.id, status: "resolved" },
      data: { status: "open", resolvedAt: null, resolutionRunId: null, resolutionEvidence: "[]", reopenedAt: now },
    });
  }
  await db.run.update({
    where: { id },
    data: { failureSignature: signature, failureClusterId: cluster.id },
  });
}

// Dispatch and watchdog errors bypass the normal quality finalizer.
export function completeRunErrors(client: PrismaClient, args: Prisma.RunUpdateManyArgs) {
  return client.$transaction(async (tx) => {
    const rows = await tx.run.updateManyAndReturn({
      where: args.where, data: args.data, select: { id: true },
    });
    for (const row of rows) await attachFailure(tx, row.id);
    return { count: rows.length };
  }, { timeout: 30_000 });
}
