import { validateAssertion } from "./assertions";
import { validateBrowserContextStep } from "../browser-cloud/context";
import { validateWebAuthnStep } from "../browser-cloud/webauthn";
import type { FlowStep } from "./types";

export type RunnerCondition =
  | { source: "variable"; name: string; operator: "equals" | "notEquals" | "contains" | "exists"; expected?: string }
  | { source: "element"; selector: string; operator: "visible" | "hidden" | "exists" | "textEquals" | "textContains"; expected?: string };
export type AdvancedStepDefinition =
  | { kind: "branch"; condition: RunnerCondition; thenSteps: FlowStep[]; elseSteps?: FlowStep[] }
  | { kind: "loop"; condition: RunnerCondition; body: FlowStep[]; maxIterations: number }
  | { kind: "waitCondition"; condition: RunnerCondition; timeoutMs?: number; pollMs?: number }
  | { kind: "uploadFixture"; fixtureId: string }
  | { kind: "downloadCheck"; expectedName?: string; maxBytes?: number; sha256?: string; containsText?: string; json?: { path: string; equals: unknown }; csv?: { headers?: string[]; rowCount?: number }; pdf?: { pageCount?: number; containsText?: string }; image?: { format: "png"; width?: number; height?: number }; zip?: { entries?: string[]; contains?: Array<{ entry: string; text: string }>; maxUncompressedBytes?: number } }
  | { kind: "actors"; timeoutMs?: number; actors: Array<{ name: string; url?: string; variables?: Record<string, string>; steps: FlowStep[] }> }
  | { kind: "barrier"; name: string; timeoutMs?: number }
  | { kind: "publish"; name: string; variable: string; secret?: boolean }
  | { kind: "networkAssert"; mockId: string; count: number }
  | { kind: "inboxWait"; inboxId: string; channel?: "email" | "sms" | "webhook"; contains?: string; timeoutMs?: number; extract?: { kind: "otp" | "url" | "json"; path?: string }; captureName?: string }
  | { kind: "inboxTotp"; inboxId: string; captureName: string };
export type FrozenRunnerFixture = { id: string; name: string; fileName: string; mimeType: string; size: number; sha256: string; dataBase64: string };
export type RunnerLabResources = { schemaVersion: 1; fixtures: FrozenRunnerFixture[] };
export type AdvancedResult = { kind: AdvancedStepDefinition["kind"]; status: "passed" | "failed"; startedAt: string; finishedAt?: string; entries: Array<{ path: string; stepId: string; action: string; status: "passed" | "failed"; durationMs: number; actor?: string; error?: string }>; details?: Record<string, unknown> };

export function advancedChildren(step: FlowStep): FlowStep[] {
  const value = step.advanced;
  return value?.kind === "branch" ? [...value.thenSteps, ...(value.elseSteps || [])] : value?.kind === "loop" ? value.body : value?.kind === "actors" ? value.actors.flatMap((actor) => actor.steps) : [];
}
const integer = (value: unknown, low: number, high: number) => Number.isInteger(value) && Number(value) >= low && Number(value) <= high;
const name = (value: unknown) => typeof value === "string" && /^[A-Za-z][\w.-]{0,63}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
export function validateCondition(value: RunnerCondition): void {
  if (!value || typeof value !== "object") throw new Error("A typed condition is required.");
  if (value.source === "variable") { if (!name(value.name) || !["equals", "notEquals", "contains", "exists"].includes(value.operator)) throw new Error("Invalid variable condition."); }
  else if (value.source === "element") { if (typeof value.selector !== "string" || !value.selector.trim() || value.selector.length > 2000 || !["visible", "hidden", "exists", "textEquals", "textContains"].includes(value.operator)) throw new Error("Invalid element condition."); }
  else throw new Error("Conditions support variables or browser elements.");
  if (value.expected !== undefined && (typeof value.expected !== "string" || value.expected.length > 20000)) throw new Error("Condition values are limited to 20000 characters.");
}
export function validateAdvancedStep(step: Pick<FlowStep, "action" | "advanced">, depth = 0, total = { count: 0 }): void {
  if (step.action !== "advanced") return;
  if (depth > 8 || ++total.count > 250) throw new Error("Advanced plans support eight nesting levels and 250 blocks.");
  const value = step.advanced; if (!value) throw new Error("Advanced step definition is required.");
  if (["branch", "loop", "waitCondition"].includes(value.kind)) validateCondition((value as { condition: RunnerCondition }).condition);
  const children = (items: FlowStep[]) => { if (!Array.isArray(items) || items.length > 250) throw new Error("Nested steps must be a bounded list."); for (const child of items) { if (!child || typeof child.action !== "string" || typeof child.id !== "string" || !child.id || child.id.length > 200) throw new Error("Nested steps require stable IDs and actions."); if (!["advanced", "api", "navigate", "launch", "click", "input", "select", "keypress", "wait", "assert", "capture", "browserContext", "webauthn"].includes(child.action)) throw new Error("Unsupported nested action: advanced blocks support typed browser/API steps."); validateAssertion(child); validateBrowserContextStep(child); validateWebAuthnStep(child); validateAdvancedStep(child, depth + 1, total); } };
  switch (value.kind) {
    case "branch": children(value.thenSteps); children(value.elseSteps || []); break;
    case "loop": if (!integer(value.maxIterations, 1, 50)) throw new Error("Loops require a limit between 1 and 50 iterations."); children(value.body); break;
    case "waitCondition": if (value.timeoutMs !== undefined && !integer(value.timeoutMs, 100, 60000) || value.pollMs !== undefined && !integer(value.pollMs, 50, 5000)) throw new Error("Conditional wait bounds are invalid."); break;
    case "uploadFixture": if (typeof value.fixtureId !== "string" || !value.fixtureId || value.fixtureId.length > 200) throw new Error("Choose a workspace fixture."); break;
    case "downloadCheck": if (value.json && (typeof value.json.path !== "string" || value.json.path.length > 512 || JSON.stringify(value.json).length > 20000) || value.csv?.headers && (!Array.isArray(value.csv.headers) || value.csv.headers.length > 100 || value.csv.headers.some((header) => typeof header !== "string" || header.length > 500))) throw new Error("Download JSON/CSV assertions are invalid."); if (value.maxBytes !== undefined && !integer(value.maxBytes, 1, 10 * 1024 * 1024) || value.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(value.sha256) || value.expectedName !== undefined && (typeof value.expectedName !== "string" || value.expectedName.length > 200) || value.containsText !== undefined && (typeof value.containsText !== "string" || value.containsText.length > 20000) || value.csv?.rowCount !== undefined && !integer(value.csv.rowCount, 0, 100000)) throw new Error("Download checks or size limits are invalid."); if (value.pdf && (value.pdf.pageCount !== undefined && !integer(value.pdf.pageCount, 1, 500) || value.pdf.containsText !== undefined && (typeof value.pdf.containsText !== "string" || value.pdf.containsText.length > 20000)) || value.image && (value.image.format !== "png" || value.image.width !== undefined && !integer(value.image.width, 1, 20000) || value.image.height !== undefined && !integer(value.image.height, 1, 20000)) || value.zip && (value.zip.maxUncompressedBytes !== undefined && !integer(value.zip.maxUncompressedBytes, 1, 25 * 1024 * 1024) || value.zip.entries && (!Array.isArray(value.zip.entries) || value.zip.entries.length > 100 || value.zip.entries.some((entry) => typeof entry !== "string" || entry.length > 300)) || value.zip.contains && (!Array.isArray(value.zip.contains) || value.zip.contains.length > 30 || value.zip.contains.some((item) => !item || typeof item.entry !== "string" || item.entry.length > 300 || typeof item.text !== "string" || item.text.length > 20000)))) throw new Error("PDF/image/ZIP assertions are invalid."); if (!value.expectedName && !value.sha256 && value.containsText === undefined && !value.json && !value.csv && !value.pdf && !value.image && !value.zip) throw new Error("Download steps need at least one content/name/checksum assertion."); break;
    case "actors": if (!Array.isArray(value.actors) || value.actors.length < 2 || value.actors.length > 4 || new Set(value.actors.map((actor) => actor.name)).size !== value.actors.length) throw new Error("Choose two to four uniquely named actors."); for (const actor of value.actors) { if (!name(actor.name) || actor.variables && (Object.keys(actor.variables).length > 50 || Object.entries(actor.variables).some(([key, text]) => !name(key) || typeof text !== "string" || text.length > 10000))) throw new Error("Actor variables or names are invalid."); if (actor.url) { const url = new URL(actor.url); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Actor URLs must be HTTP(S) without credentials."); } children(actor.steps); } if (value.timeoutMs !== undefined && !integer(value.timeoutMs, 100, 120000)) throw new Error("Actor timeout must be at most 120000ms."); break;
    case "barrier": if (!name(value.name) || value.timeoutMs !== undefined && !integer(value.timeoutMs, 100, 60000)) throw new Error("Invalid barrier name or timeout."); break;
    case "publish": if (!name(value.name) || !name(value.variable)) throw new Error("Shared variables require safe names."); break;
    case "networkAssert": if (!name(value.mockId) || !integer(value.count, 0, 100000)) throw new Error("Network assertion requires a mock ID and exact count."); break;
    case "inboxWait":
    case "inboxTotp":
      if (typeof value.inboxId !== "string" || !value.inboxId || value.inboxId.length > 200 || (value.captureName !== undefined && !name(value.captureName))) throw new Error("Choose an inbox and a safe capture name.");
      if (value.kind === "inboxTotp" && !name(value.captureName)) throw new Error("TOTP needs a capture variable.");
      if (value.kind === "inboxWait" && (value.channel !== undefined && !["email", "sms", "webhook"].includes(value.channel) || value.timeoutMs !== undefined && !integer(value.timeoutMs, 100, 30000) || value.contains !== undefined && (typeof value.contains !== "string" || value.contains.length > 500) || value.extract && (!["otp", "url", "json"].includes(value.extract.kind) || value.extract.path !== undefined && (typeof value.extract.path !== "string" || value.extract.path.length > 512)))) throw new Error("Invalid inbox matching or extraction settings.");
      break;
    default: throw new Error("Unsupported advanced step kind.");
  }
}
export function assertAdvancedExecutionSupport(steps: FlowStep[], target: { executionMode: string; source?: string }): void {
  if (steps.some((step) => step.action === "advanced") && (target.executionMode !== "cloud" || ["mobile", "native", "desktop"].includes(target.source || ""))) throw new Error("Advanced blocks currently require a cloud browser runner. Private/native advanced execution is unsupported.");
}
