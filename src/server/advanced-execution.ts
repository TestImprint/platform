import { HTTPException } from "hono/http-exception";
import { assertAdvancedExecutionSupport } from "../lib/runner/advanced-types";
import type { ExecutionDefinition } from "./definitions";

export function assertRunnerLabTarget(definition: ExecutionDefinition, target: { executionMode: string; mobile?: boolean; source?: string }) {
  try {
    assertAdvancedExecutionSupport(definition.steps, { executionMode: target.executionMode, source: target.mobile ? "mobile" : target.source });
    if ((target.executionMode !== "cloud" || target.mobile) && definition.networkMocks.some((mock) => mock.responses || mock.expectedCount !== undefined || mock.operationName || mock.requestAssertions)) throw new Error("Network sequences, operation matching and request expectations require a cloud browser runner.");
  } catch (error) { throw new HTTPException(400, { message: error instanceof Error ? error.message : "Unsupported advanced execution target." }); }
}
