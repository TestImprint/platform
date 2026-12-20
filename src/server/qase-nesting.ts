import type { Prisma } from "@prisma/client";
import { HTTPException } from "hono/http-exception";
import type { QaseStep } from "./integrations/qase";

// Both callers verify the case in the active workspace inside this transaction.
// Never recreate steps merely to attach presentation metadata.
export async function restoreQaseNesting(tx: Prisma.TransactionClient, testCaseId: string, source: QaseStep[]) {
  const steps = await tx.testCaseStep.findMany({
    where: { testCaseId }, orderBy: [{ position: "asc" }, { id: "asc" }],
    select: { id: true, position: true, instruction: true, expectedResult: true, qaseDepth: true },
  });
  if (steps.length !== source.length || steps.some((step, index) =>
    step.instruction !== source[index].instruction || step.expectedResult !== source[index].expectedResult)) {
    throw new HTTPException(409, { message: "The steps or expected results differ from Qase. No changes were made." });
  }
  const changed = new Map<number, string[]>();
  for (const [index, step] of steps.entries()) {
    const depth = source[index].qaseDepth;
    if (step.qaseDepth === depth) continue;
    const ids = changed.get(depth) ?? [];
    ids.push(step.id);
    changed.set(depth, ids);
    step.qaseDepth = depth;
  }
  for (const [qaseDepth, ids] of changed) {
    await tx.testCaseStep.updateMany({ where: { testCaseId, id: { in: ids } }, data: { qaseDepth } });
  }
  return steps;
}
