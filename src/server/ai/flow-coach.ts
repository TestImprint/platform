import { z } from "zod";
import { generateStructuredOutput } from "./provider";

/**
 * AI flow-coach.
 *
 * Reads a flow's recorded steps + recent run history (durations, status,
 * triage, visual-diff drift) and returns ranked insights about test
 * quality. The differentiator vs. generic linting: the model has access
 * to *behavior* data (which steps are slow on average, which assertions
 * are flaky, where the page actually changes visually) — not just the
 * static structure of the test.
 *
 * Insights cover:
 *   - Slow steps that should be replaced with explicit waits/assertions
 *   - Missing assertions in flows that all-pass but never verify outcome
 *   - Brittle selectors with low specificity
 *   - Dead/redundant steps that don't change page state
 *   - Visual changes the test never asserts against
 *   - Flake patterns (intermittent failures on the same step)
 *
 * Shares the workspace provider and validated output path with failure triage.
 */


export const COACH_MODEL = "claude-haiku-4-5";

export type CoachStepInfo = {
  index: number;
  action: string;
  selector?: string;
  value?: string;
  text_content?: string;
  assertion_type?: string;
  // Per-step aggregate data computed across recent runs.
  meanDurationMs: number | null;
  // Number of recent runs where this step failed. Helps the model spot
  // intermittent vs systematic failures.
  failureCount: number;
  // Highest visual-diff percent observed on this step across recent
  // passing runs. Hints at "the UI changed but the test doesn't check."
  maxDiffPercent: number | null;
};

export type CoachRunSummary = {
  status: string;
  durationMs: number | null;
  finishedAt: string | null;
  failedStepIndex: number | null;
  // Just the AI triage's category, not the full text — keeps prompt lean.
  triageCategory: string | null;
};

export type CoachInput = {
  flow: {
    id: string;
    name: string;
    source: string;
    stepCount: number;
  };
  // Aggregate stats for the flow as a whole.
  stats: {
    runs: number;
    passed: number;
    failed: number;
    meanDurationMs: number | null;
    // % of total runs where a step that previously passed now failed.
    flakeIndicator: number | null;
  };
  steps: CoachStepInfo[];
  recentRuns: CoachRunSummary[];
};

const Severity = z.enum(["high", "medium", "low"]);

const InsightSchema = z.object({
  // Short identifier for what kind of issue this is. Free-form so the
  // model can describe novel patterns; the UI just shows it as a tag.
  category: z.string().describe(
    "A short tag for the issue type, kebab-case. e.g. 'slow-step', 'missing-assertion', 'brittle-selector', 'dead-step', 'visual-drift-uncovered', 'flaky-step'.",
  ),
  severity: Severity.describe(
    "high = breaking the test or seriously degrading reliability. medium = bad practice, slow but tolerable. low = minor polish.",
  ),
  // The 0-indexed step this insight is about, when applicable. null for
  // flow-level observations.
  stepIndex: z.number().int().nullable().describe(
    "The step this insight is about, 0-indexed. Null when the insight applies to the whole flow.",
  ),
  insight: z.string().describe(
    "One sentence stating the issue, citing concrete evidence from the input. e.g. 'Step 3 averages 4.2 seconds; the recorded selector waits for the page to load instead of asserting on the dashboard heading.'",
  ),
  suggestedChange: z.string().describe(
    "One concrete sentence the engineer can act on. e.g. 'Replace the click with an assertion that the dashboard h1 contains the user's name; this verifies behavior and removes the implicit wait.'",
  ),
  evidence: z.string().describe(
    "1-2 short fragments quoting numbers or selectors from the input that justify the insight. e.g. 'meanDurationMs=4180; recorded action=click; selector=button.btn-primary'.",
  ),
});

const CoachResultSchema = z.object({
  insights: z.array(InsightSchema).max(8).describe(
    "Up to 8 ranked insights, highest-severity first. Empty array when the flow looks healthy — don't invent issues.",
  ),
  summary: z.string().describe(
    "One short sentence describing the flow's overall test-quality posture. e.g. 'Flow is reliable but slow; two steps could be replaced with explicit assertions.' or 'Healthy flow with no obvious improvements.'",
  ),
});

export type CoachInsight = z.infer<typeof InsightSchema>;
export type CoachResult = z.infer<typeof CoachResultSchema>;

// ── System prompt ──────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are the test-quality coach for TestImprint, a QA automation platform.

The user has a recorded browser test ("flow") and wants advice on how to improve it. Unlike a static linter, you have access to actual *behavior* data: how long each step takes on average, how often each step has failed across recent runs, where the UI has visually changed across recent runs, what AI triage categorized recent failures as. Use this data — your value over a generic linter is grounding in reality.

Output a JSON object with up to 8 ranked insights, highest-severity first, plus a one-sentence summary of the flow's overall health.

## Insight categories you should look for

Use the listed tag values when the issue matches; coin a new kebab-case tag for novel patterns. Don't invent categories that aren't supported by the data — every insight must cite concrete evidence.

### slow-step (medium)
A step's \`meanDurationMs\` is unusually high (> 3000ms) and the action is \`click\` or \`navigate\` followed by an implicit wait. The user is paying for the page to load with idle time; an explicit assertion verifying the new content would be both faster *and* more meaningful.

Suggested change shape: "Replace the bare click with an assertion that the heading or key element on the new page is visible — explicit verification + removes the implicit wait."

### missing-assertion (high)
A flow has 0 \`assert\` steps and ends with a \`click\` whose result isn't verified. The test "passes" as long as the click doesn't error, but the test isn't actually testing whether the action *worked*. Surface this every time.

Suggested change shape: "Add an assertion that <expected outcome of the last step> — currently the test passes even if the action failed silently."

### brittle-selector (medium-high)
A step uses a low-specificity selector like \`button\`, \`.btn\`, \`div > div > div\`, or a single class with a generated suffix like \`.css-1a2b3c\`. The fact that the test currently passes is luck — any minor DOM reorganization will break it.

Suggested change shape: "Use a stable attribute (data-testid, aria-label, or visible text content) instead of <fragile selector>." If the workspace data shows other flows using \`data-testid\` patterns, mention that the convention exists.

### dead-step (low-medium)
A step's action and selector look like duplicate work — e.g. a \`click\` immediately preceded by another click on the same selector, or two consecutive \`navigate\` actions to the same URL. Probably an artifact of recording.

Suggested change shape: "Remove the redundant step at index N — it duplicates step M and adds latency without testing anything."

### visual-drift-uncovered (medium)
A step has \`maxDiffPercent\` > 5% but the flow has no assertion covering that step. The UI is visibly changing on recent runs but the test wouldn't catch a regression because it never checks the affected element.

Suggested change shape: "Add a visible-text assertion at step N — the UI in this region drifts ~X% across runs, indicating active development that could regress without coverage."

### flaky-step (high)
A step's \`failureCount\` is non-zero but less than half the recent runs — the same step intermittently fails across runs. Either a timing issue, a race condition, or an unstable selector.

Suggested change shape: "Step N has failed in 3 of 10 recent runs with no consistent error pattern. Consider an explicit wait on the target element being visible and stable, or replace the selector with a more deterministic locator."

### data-coupling (low)
The step's \`value\` field looks like it depends on test data that's been hardcoded (an email like \`test@test.com\`, a literal date, a numeric id). The test will silently fail when that data shape changes.

Suggested change shape: "Replace the hardcoded value 'X' with a workspace fixture or a per-run-generated value — the literal will fail when the underlying data is reset."

## Severity calibration

- **high** — The flow is currently broken or will break imminently OR the test isn't actually testing anything (missing-assertion). User should fix today.
- **medium** — The flow works but is fragile, slow, or low-coverage. Fix this sprint.
- **low** — Minor polish that improves clarity but the test would survive without it.

If you're tempted to mark something "medium" but you can't quote concrete evidence, downgrade to "low" or omit the insight.

## Evidence requirements

Every insight must cite specific numbers or strings from the input. Examples:

✅ "meanDurationMs=4180 on a click action; no following assertion."
✅ "selector=.css-1a2b3c-button; class name looks auto-generated."
✅ "failureCount=3 across 10 recent runs; triageCategory=flake."

❌ "This step is slow." (no numbers)
❌ "The selector looks fragile." (no quote)

## What NOT to do

- Don't return more than 8 insights. If the flow has more issues, surface the top 8 by severity — the user can run again after addressing those.
- Don't return an insight for every step just because you can. A healthy flow gets an empty insights array and a happy summary.
- Don't generate insights about steps that don't appear in the input. Step indices must reference real steps; null is fine for flow-level insights.
- Don't write generic suggestedChange like "Improve this step." Always tell the user *what* to change *to*.
- Don't include narrative or markdown. The UI renders these as plain strings.

## Summary line

The \`summary\` field is one sentence, under 25 words, describing the flow's overall posture:

✅ "Healthy flow with three minor improvements available — mostly assertion coverage."
✅ "Flaky and slow; the implicit waits in steps 3 and 5 should be replaced with explicit assertions."
✅ "Solid coverage and stable — no improvements suggested."

Return strictly valid JSON. No markdown fencing, no preamble.`;

export async function coachFlow(input: CoachInput, workspaceId: string): Promise<CoachResult> {
  const response = await generateStructuredOutput({
    workspaceId,
    system: SYSTEM_PROMPT,
    messages: [
      { role: "user", content: JSON.stringify(input) },
    ],
    schema: CoachResultSchema,
    schemaName: "CoachResult",
    model: COACH_MODEL,
    maxTokens: 4096,
  });

  return response.parsed_output;
}
