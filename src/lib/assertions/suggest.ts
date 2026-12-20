// src/lib/assertions/suggest.ts
import {
  CHUNK_SIZE,
  ProposedAssertionSchema,
  type ProposedAssertion,
  type SuggestRequest,
  type SuggestResponse,
  type TrimmedSnapshot,
} from "./types";
import { getLLMClient } from "./llmClient";
import type { LLMClient } from "./llmClient";
import { SYSTEM_PROMPT, PROPOSE_ASSERTIONS_TOOL_SCHEMA } from "./prompt";

interface Options {
  client?: LLMClient;
}

function buildUserMessage(
  steps: Array<Record<string, unknown>>,
  snapshots: Record<string, TrimmedSnapshot>,
  baseIndex: number
): string {
  const stepsView = steps.map((s, i) => ({ index: baseIndex + i, ...s }));
  const snapshotsView: Record<string, TrimmedSnapshot> = {};
  for (let i = 0; i < steps.length; i++) {
    const realIdx = baseIndex + i;
    const snap = snapshots[String(realIdx)];
    if (snap) snapshotsView[String(realIdx)] = snap;
  }
  return JSON.stringify({ steps: stepsView, snapshots: snapshotsView }, null, 2);
}

function chunk<T>(arr: T[], size: number): Array<{ items: T[]; offset: number }> {
  if (arr.length <= size) return [{ items: arr, offset: 0 }];
  const out: Array<{ items: T[]; offset: number }> = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push({ items: arr.slice(i, i + size), offset: i });
  }
  return out;
}

function dedup(assertions: ProposedAssertion[]): ProposedAssertion[] {
  const seen = new Set<string>();
  const out: ProposedAssertion[] = [];
  const sorted = [...assertions].sort((a, b) => a.afterStepIndex - b.afterStepIndex);
  for (const a of sorted) {
    const key = `${a.assertion_type}|${a.selector}|${a.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

export async function suggestAssertions(
  req: SuggestRequest,
  opts: Options = {}
): Promise<SuggestResponse> {
  const client = opts.client ?? getLLMClient();
  const { steps, snapshots } = req;

  const chunks = chunk(steps, CHUNK_SIZE);
  const all: ProposedAssertion[] = [];
  let droppedMalformed = 0;

  for (const { items, offset } of chunks) {
    const userMessage = buildUserMessage(items, snapshots, offset);
    let raw: unknown;
    try {
      raw = await client.proposeAssertions({
        systemPrompt: SYSTEM_PROMPT,
        userMessage,
        schema: PROPOSE_ASSERTIONS_TOOL_SCHEMA,
      });
    } catch (err) {
      throw new Error(`LLM call failed: ${(err as Error).message}`);
    }

    const items_raw = (raw as { assertions?: unknown }).assertions;
    if (!Array.isArray(items_raw)) {
      droppedMalformed += 1;
      continue;
    }

    for (const item of items_raw) {
      const parsed = ProposedAssertionSchema.safeParse(item);
      if (parsed.success) {
        all.push(parsed.data);
      } else {
        droppedMalformed += 1;
      }
    }
  }

  const final = dedup(all);
  return { assertions: final, droppedMalformed };
}
