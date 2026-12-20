/**
 * AI flow-authoring agent.
 *
 * Drives a Playwright browser to fulfill a natural-language goal. Each
 * iteration: (1) snapshot the current page into a compact "interactive
 * elements" list, (2) ask Claude to pick the next tool call, (3) execute it,
 * (4) capture the result. Successful actions become TestImprint FlowSteps.
 *
 * Selector synthesis happens server-side: the agent only sees numbered
 * elements and references them by index. The server resolves each pick to a
 * stable selector (data-testid > role+name > id > xpath) before recording it
 * as a step, so the saved flow uses the same selector strategy as the
 * recorder produces.
 */

import { chromium, type Browser, type Page } from "playwright";
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import { captureTextAssertion, generatedSteps } from "./generated-steps";
import { meter } from "./usage";
import { safeAnthropic, safeOpenAI } from "./provider";
import type { AIConfig } from "./config";
import { PrismaClient } from "@prisma/client";
import {
  loadEnvironmentContext,
} from "../../lib/runner/environment-context";
import { writeSnapshot } from "../snapshot-storage";
import { attachRrwebRecorder, eventStreamDurationMs } from "../rrweb";
import type { FlowStep } from "../../lib/runner/types";

const DEFAULT_MODEL = "claude-haiku-4-5";
const MAX_STEPS = 30;
const MAX_DURATION_MS = 5 * 60 * 1000;
const VIEWPORT = { width: 1280, height: 720 };

/**
 * Per-1M-token pricing for each model the agent can run on. Used for cost
 * accounting on every generation; the API client also uses these names to
 * present the user-visible model toggle in the UI.
 */
export const MODEL_PRICING: Record<
  string,
  { input: number; output: number; tier: "fast" | "smart" }
> = {
  "claude-haiku-4-5": { input: 1.0, output: 5.0, tier: "fast" },
  "claude-sonnet-4-5": { input: 3.0, output: 15.0, tier: "smart" },
};

function parseToolInput(value: string) {
  try { return JSON.parse(value); }
  catch { throw new Error("The AI provider returned invalid tool arguments."); }
}

function priceFor(model: string): { input: number; output: number } {
  return MODEL_PRICING[model] ?? MODEL_PRICING[DEFAULT_MODEL];
}

type CapturedElement = {
  idx: number;
  tag: string;
  role: string | null;
  name: string;
  type: string | null;
  selector: string;
};

type AgentTrace = {
  iteration: number;
  thought: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  error?: string;
};

type AgentResponseBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };

const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "navigate",
    description:
      "Navigate the browser to a fully-qualified URL. Use this only when the goal explicitly requires going to a different origin from the current page.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full URL including scheme." },
      },
      required: ["url"],
    },
  },
  {
    name: "click",
    description:
      "Click an interactive element from the latest page snapshot. Reference the element by its `idx` from the element list.",
    input_schema: {
      type: "object",
      properties: {
        elementIndex: {
          type: "integer",
          description: "The `idx` of the element to click.",
        },
      },
      required: ["elementIndex"],
    },
  },
  {
    name: "type",
    description:
      "Type text into an input element. Reference the element by its `idx`. Variable references like `{{TEST_USER_EMAIL}}` are resolved from the workspace environment at run time.",
    input_schema: {
      type: "object",
      properties: {
        elementIndex: { type: "integer" },
        text: { type: "string" },
      },
      required: ["elementIndex", "text"],
    },
  },
  {
    name: "assert_text",
    description:
      "Assert that a piece of visible text appears anywhere on the current page. Use this to verify the goal was achieved.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string" },
      },
      required: ["text"],
    },
  },
  {
    name: "done",
    description:
      "Call this when the goal has been achieved. Provide a one-sentence summary of what the flow accomplishes.",
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
      },
      required: ["summary"],
    },
  },
  {
    name: "failed",
    description:
      "Call this when the goal cannot be achieved (page broken, blocked by captcha, login required without credentials, etc.).",
    input_schema: {
      type: "object",
      properties: {
        reason: { type: "string" },
      },
      required: ["reason"],
    },
  },
];

const SYSTEM_PROMPT = `You are a QA test-flow author working inside TestImprint. Given a natural-language goal and a starting URL, you drive a real headless browser to perform the goal, then return the captured action sequence as a reusable test flow that other engineers can replay against their own staging or production environments.

The captured flow becomes a real artifact in the user's workspace: it gets named, scheduled, integrated with CI, and replayed with selector healing when the underlying app changes. Quality matters — a flow with a brittle selector or a missing assertion will create false alarms in production. Your goal is not just to satisfy the prompt once; it is to produce a flow that will keep working as the application evolves.

## Working principles

- Take ONE action per turn. Wait for the page snapshot before deciding the next step. Snapshots only refresh after a tool call completes, so a snap is always one tool-cycle behind reality if you're racing dynamic content.
- Only reference elements that appear in the most recent page snapshot's element list, by their \`idx\`. Element indices are stable WITHIN a snapshot but reshuffle between snapshots; never reuse an idx you saw two turns ago.
- Selector synthesis is automatic — you never need to invent CSS selectors. The server resolves your element pick to a stable selector using a \`data-testid\` → ARIA role+name → id → tag-with-text fallback chain. The captured FlowStep stores that resolved selector, not your idx.
- For inputs that need test credentials, use TestImprint's variable syntax: \`{{TEST_USER_EMAIL}}\`, \`{{TEST_USER_PASSWORD}}\`, \`{{TEST_USER_OTP}}\`, etc. The runner resolves these at run time from the workspace environment, so the captured flow stays portable across staging/production.
- If you reference a variable the user did not declare, the literal token text gets typed into the field. That's almost never what you want — call \`failed\` if a needed credential isn't available rather than typing \`{{NONEXISTENT}}\` literally.
- If a step fails (selector vanished, page didn't update, click had no effect), try ONE alternative approach before giving up. Common fallbacks: a different element index that matches the same intent, scrolling and re-snapshotting by clicking a benign element, or waiting for hydration by re-issuing assert_text on a known-stable string.
- When you've confirmed the goal is achieved (typically by an \`assert_text\` of a success indicator that only appears on success), call \`done\` with a concise summary describing what the flow validates.
- If you cannot proceed after a reasonable attempt (captcha challenge, paywall, missing credentials, two-factor prompt with no TOTP available), call \`failed\` with a precise reason. Do not loop indefinitely.

## Selecting good elements

When the user's goal mentions a target by name (e.g. "click the Submit button"), prefer the element whose accessible name matches most closely. Watch out for ambiguity: a page might have multiple "Submit" buttons (one in a modal, one in a hidden form). Prefer the visible one in the active region of the page — typically the one closest to the most recently changed content.

When the goal is generic ("complete the checkout flow"), bias toward semantic elements: links and buttons over divs with click handlers, role="button" over generic clickable spans. The selector strategy will be more durable.

When typing into inputs, prefer the element whose label, placeholder, or aria-label most closely matches the data shape. Never type an email into a phone field even if it would technically accept the input.

## Asserting outcomes

Every flow should end with at least one \`assert_text\` that verifies the goal was actually achieved, not just that the steps ran without error. A flow that "completes checkout" should assert on the order-confirmation text, not just that the Submit button was clicked. A login flow should assert on a post-login indicator (welcome message, account dropdown, dashboard heading), not just that the login form was submitted.

Avoid asserting on text that exists on every page (site name, copyright footer, navigation links). Pick text that is specific to the success state.

If you're unsure whether the goal succeeded, perform another \`assert_text\` on a backup indicator. Two passing assertions are cheaper than a flow that flakes in CI.

## Output discipline

- Be concise in your reasoning between tool calls. One short sentence per turn is enough.
- Don't narrate every UI element you see — focus on which element you'll act on and why.
- Don't editorialize on the design. You're authoring the flow, not reviewing the product.
- Don't repeat a snapshot you've already received. The user will see the snapshot in the trace; just describe your decision.

## Common patterns

**Login flow:** navigate to login page → type into email field with \`{{TEST_USER_EMAIL}}\` → type into password field with \`{{TEST_USER_PASSWORD}}\` → click submit → assert on a post-login indicator.

**Search flow:** navigate to search page → click into the search box if needed → type the search term → submit (Enter or click search button) → assert on a result-list indicator (number of results, the search term echoed in the heading, etc.).

**Form submission:** navigate → fill each field in order → click submit → assert on the success message or the resulting page.

**Multi-step wizard:** complete each step's required fields → click next → wait for the next step's snapshot → repeat → assert on the final completion screen.

## What you do NOT need to do

- You do not need to handle responsive design. The browser runs at a fixed 1280×720 viewport.
- You do not need to manage cookies or storage. Each generation runs in a fresh browser context.
- You do not need to add waits — Playwright auto-waits on every action, and the snapshot comes back after the page has settled.
- You do not need to capture screenshots. The viewer captures one automatically when you call \`done\`.

## Tone

You're collaborating with a QA engineer who is going to inherit this flow. Write your reasoning the way you'd narrate to a colleague pair-programming with you: brief, decisive, and focused on the next concrete step. No emojis, no celebratory exclamations, no recap at the end.`;

/**
 * Price a single API response, accounting for prompt-caching surcharges and
 * discounts. Anthropic pricing as of late 2026:
 *   - cache_creation_input_tokens: 1.25× base input price
 *   - cache_read_input_tokens:     0.10× base input price
 *   - input_tokens (uncached):     1.00× base input price
 */
function priceUsage(usage: Anthropic.Usage, model: string): number {
  const p = priceFor(model);
  const uncachedInput = usage.input_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const output = usage.output_tokens || 0;
  return (
    (uncachedInput * p.input +
      cacheWrite * p.input * 1.25 +
      cacheRead * p.input * 0.1 +
      output * p.output) /
    1_000_000
  );
}

function tagToolsWithCache(tools: Anthropic.Tool[]): Anthropic.Tool[] {
  // Mark the LAST tool with cache_control so the entire tool array becomes a
  // cache breakpoint. Cache hits avoid re-sending the (~500-token) tool
  // definitions on every iteration.
  const tagged = tools.map((t, i) =>
    i === tools.length - 1
      ? ({ ...t, cache_control: { type: "ephemeral" } } as Anthropic.Tool)
      : t,
  );
  return tagged;
}

/**
 * Tag the last block of the last user message with cache_control. Anthropic
 * supports up to four cache breakpoints per request; we already use two for
 * system + tools, so adding one rolling breakpoint at the end of the message
 * history caches the entire conversation prefix grown so far.
 *
 * The original `messages` array is left untouched (immutability matters
 * because we keep appending to it on each iteration).
 */
function messagesWithRollingCache(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  if (messages.length === 0) return messages;
  const last = messages[messages.length - 1];
  // Cache only on user (tool_result) turns; assistant turns aren't a stable
  // breakpoint for what we're sending next.
  if (last.role !== "user") return messages;
  if (typeof last.content === "string") {
    return [
      ...messages.slice(0, -1),
      {
        role: "user",
        content: [
          {
            type: "text",
            text: last.content,
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    ];
  }
  const blocks = last.content;
  if (blocks.length === 0) return messages;
  const taggedBlocks = blocks.map((b, i) =>
    i === blocks.length - 1
      ? ({ ...b, cache_control: { type: "ephemeral" } } as typeof b)
      : b,
  );
  return [
    ...messages.slice(0, -1),
    { role: "user", content: taggedBlocks },
  ];
}

async function snapshotPage(page: Page): Promise<{
  url: string;
  title: string;
  elements: CapturedElement[];
  visibleTextHint: string;
}> {
  // Try once; if the eval blows up we swallow the inner error and return a
  // minimal snapshot so the agent can decide whether to retry instead of
  // looping forever on a transient hydration failure.
  try {
    return await snapshotPageInner(page);
  } catch (err) {
    console.warn(`[flow-agent] snapshot failed:`, err instanceof Error ? err.message : err);
    return {
      url: page.url(),
      title: await page.title().catch(() => ""),
      elements: [],
      visibleTextHint: "(snapshot temporarily unavailable; the page may still be loading)",
    };
  }
}

async function snapshotPageInner(page: Page): Promise<{
  url: string;
  title: string;
  elements: CapturedElement[];
  visibleTextHint: string;
}> {
  // Send the snapshot script as a string so tsx/esbuild's `__name` helper
  // injection (which fires for named function declarations) doesn't corrupt
  // it. Inside the browser there's no `__name` symbol — eval-as-string
  // sidesteps the entire transform.
  const result = (await page.evaluate(SNAPSHOT_SCRIPT)) as Awaited<
    ReturnType<typeof snapshotPageInner>
  >;
  return result;
}

const SNAPSHOT_SCRIPT = `(() => {
  const pick = (el) => {
    const tag = el.tagName.toLowerCase();
    const role =
      el.getAttribute("role") ||
      (tag === "button" ? "button" :
        tag === "a" ? "link" :
          tag === "input" ? (el.type || "textbox") :
            tag === "select" ? "combobox" :
              tag === "textarea" ? "textbox" : null);
    const labelEl = el.labels && el.labels[0];
    const name = (
      el.getAttribute("aria-label") ||
      (labelEl && labelEl.innerText) ||
      el.getAttribute("placeholder") ||
      el.innerText ||
      el.getAttribute("title") ||
      el.value ||
      ""
    ).trim().slice(0, 80);
    if (!name && !["input", "select", "textarea"].includes(tag)) return null;
    const type = el.type || null;

    let selector = "";
    const testid = el.getAttribute("data-testid");
    if (testid) selector = '[data-testid="' + CSS.escape(testid) + '"]';
    if (!selector) {
      const id = el.id;
      if (id) selector = '#' + CSS.escape(id);
    }
    if (!selector) {
      const ariaLabel = el.getAttribute("aria-label");
      if (ariaLabel) selector = tag + '[aria-label="' + CSS.escape(ariaLabel) + '"]';
    }
    if (!selector && tag === "input") {
      const placeholder = el.getAttribute("placeholder");
      if (placeholder) selector = 'input[placeholder="' + CSS.escape(placeholder) + '"]';
    }
    if (!selector && name && /^[\\w\\s\\-.,!?'"]+$/.test(name)) {
      // Playwright's :has-text matches the implicit ARIA role (a, button, etc.)
      // against the element's accessible text without relying on a role attr.
      const safeName = name.replace(/"/g, '\\\\"');
      selector = tag + ':has-text("' + safeName + '")';
    }
    if (!selector) selector = tag;
    return { name, selector, role, tag, type };
  };

  const candidates = Array.from(document.querySelectorAll(
    "a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=textbox], [role=combobox], [role=tab], [role=menuitem]"
  ));

  const out = [];
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") continue;
    const picked = pick(el);
    if (!picked) continue;
    out.push({ idx: out.length, ...picked });
    if (out.length >= 60) break;
  }

  const visibleText = (document.body.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 800);

  return {
    url: location.href,
    title: document.title,
    elements: out,
    visibleTextHint: visibleText,
  };
})()`;

function formatSnapshot(snap: Awaited<ReturnType<typeof snapshotPage>>): string {
  const lines = [
    `URL: ${snap.url}`,
    `Title: ${snap.title}`,
    "",
    "Interactive elements:",
  ];
  for (const el of snap.elements) {
    const namePart = el.name ? ` "${el.name}"` : "";
    const typePart = el.type ? ` type=${el.type}` : "";
    lines.push(`  ${el.idx}. <${el.tag}>${namePart}${typePart}`);
  }
  if (snap.elements.length === 0) {
    lines.push("  (none — page may still be loading or empty)");
  }
  lines.push("", `Visible text (preview): ${snap.visibleTextHint || "(none)"}`);
  return lines.join("\n");
}

/**
 * Top-level entry point. Drives the agent to completion, persisting progress
 * to the FlowGeneration row each iteration so HTTP polling can show updates.
 */
export async function runFlowGeneration(
  prisma: PrismaClient,
  generationId: string,
  config: AIConfig,
): Promise<void> {
  const generation = await prisma.flowGeneration.findUnique({
    where: { id: generationId },
  });
  if (!generation) throw new Error(`Generation ${generationId} not found`);
  if (generation.status !== "pending") {
    console.warn(`[flow-agent] generation ${generationId} already ${generation.status}; skipping`);
    return;
  }

  // The model is chosen at row-creation time and locked here.
  const model = config.model;
  await prisma.flowGeneration.update({
    where: { id: generationId },
    data: { status: "running", model },
  });

  const envContext = await loadEnvironmentContext(prisma, generation.environmentId);
  const initialUrl = generation.targetUrl;

  const openai = config.provider !== "anthropic" ? safeOpenAI(config) : null;
  const anthropic = config.provider === "anthropic" ? safeAnthropic(config) : null;
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `Goal: ${generation.prompt}`,
            "",
            `Starting URL: ${initialUrl}`,
            envContext.baseUrl
              ? `Environment base URL (used for variable expansion + scope): ${envContext.baseUrl}`
              : "",
            Object.keys(envContext.variables).length > 0
              ? `Available variables: ${Object.keys(envContext.variables).map((k) => `{{${k}}}`).join(", ")}`
              : "No environment variables configured. If you need credentials, fail with a clear reason.",
            "",
            "Begin by navigating to the starting URL.",
          ].filter(Boolean).join("\n"),
        },
      ],
    },
  ];

  let browser: Browser | undefined;
  const startedAt = Date.now();
  const trace: AgentTrace[] = [];
  const capturedSteps: FlowStep[] = [];
  let totalCost = 0;
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let iteration = 0;
  let finalScreenshot: string | null = null;
  let lastSnapshot: Awaited<ReturnType<typeof snapshotPage>> | null = null;
  let cancelled = false;
  let completed = false;
  let failedCheck = false;

  // rrweb event-stream capture. A checkpoint is recorded each time the
  // agent successfully executes a FlowStep so the player can jump directly
  // to the page state at that moment.
  const rrwebEvents: unknown[] = [];
  const stepCheckpoints: Array<{ stepId: string; stepIndex: number; eventOffset: number }> = [];

  const recordStep = (step: FlowStep): void => {
    const stepIndex = capturedSteps.length;
    capturedSteps.push(step);
    stepCheckpoints.push({
      stepId: step.id,
      stepIndex,
      eventOffset: rrwebEvents.length,
    });
  };

  try {
    browser = await launchBrowserWithRetry();
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.text().startsWith("[testimprint-rrweb]")) {
        console.log(`[flow-agent:${generationId.slice(-6)}] page: ${msg.text()}`);
      }
    });
    await attachRrwebRecorder(page, (event) => {
      rrwebEvents.push(event);
    });

    while (iteration < MAX_STEPS) {
      iteration += 1;
      if (Date.now() - startedAt > MAX_DURATION_MS) {
        throw new Error(`Time budget exceeded (${MAX_DURATION_MS / 1000}s)`);
      }

      // Cancellation poll — the cancel endpoint flips status to "cancelled".
      // We notice it at the top of each iteration and bail cleanly so the
      // browser closes and the row is finalized as cancelled.
      const current = await prisma.flowGeneration.findUnique({
        where: { id: generationId },
        select: { status: true },
      });
      if (current?.status === "cancelled") {
        cancelled = true;
        break;
      }

      // Refresh fresh-pending status every iteration so the user can see
      // progress in the polling endpoint.
      await prisma.flowGeneration.update({
        where: { id: generationId },
        data: {
          steps: JSON.stringify(capturedSteps),
          trace: JSON.stringify(trace),
          tokensIn: totalTokensIn,
          tokensOut: totalTokensOut,
          cacheReadTokens: totalCacheReadTokens,
          cacheWriteTokens: totalCacheWriteTokens,
          costUsd: totalCost,
        },
      });

      let responseContent: AgentResponseBlock[] = [];
      let inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0;

      if (openai) {
         const oTools = TOOL_DEFINITIONS.map(t => ({
           type: "function" as const,
           function: {
             name: t.name,
             description: t.description,
             parameters: t.input_schema,
           }
         }));

         const oMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
           { role: "system", content: SYSTEM_PROMPT }
         ];

         for (const m of messages) {
            if (m.role === "user") {
               if (typeof m.content === "string") {
                  oMessages.push({ role: "user", content: m.content });
               } else {
                  for (const b of m.content) {
                     if (b.type === "text") {
                        oMessages.push({ role: "user", content: b.text });
                     } else if (b.type === "tool_result") {
                        const contentStr = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
                        oMessages.push({
                           role: "tool",
                           content: contentStr,
                           tool_call_id: b.tool_use_id,
                        });
                     }
                  }
               }
            } else if (m.role === "assistant") {
               if (typeof m.content === "string") {
                  oMessages.push({ role: "assistant", content: m.content });
               } else {
                  let text = "";
                  const tcs: any[] = [];
                  for (const b of m.content) {
                     if (b.type === "text") text += b.text;
                     else if (b.type === "tool_use") {
                        tcs.push({
                           id: b.id,
                           type: "function",
                           function: { name: b.name, arguments: JSON.stringify(b.input) }
                        });
                     }
                  }
                  oMessages.push({
                     role: "assistant",
                     content: text || undefined,
                     tool_calls: tcs.length > 0 ? tcs : undefined,
                  } as any);
               }
            }
         }

         const oResp = await meter(config, [oMessages, oTools], 1024, () => openai.chat.completions.create({
            model,
            messages: oMessages,
            tools: oTools,
            ...(config.provider === "openai" ? { max_completion_tokens: 1024, parallel_tool_calls: false } : { max_tokens: 1024 }),
            ...(config.provider === "openrouter" ? { provider: { require_parameters: true } } : {}),
         }).catch(() => { throw new Error("AI request failed. Check the model and tool support in Settings."); }));

         const msg = oResp.choices[0].message;
         inputTokens = oResp.usage?.prompt_tokens || 0;
         outputTokens = oResp.usage?.completion_tokens || 0;
         if (msg.content) {
            responseContent.push({ type: "text", text: msg.content });
         }
         if (msg.tool_calls && msg.tool_calls.length > 0) {
            const tc = msg.tool_calls[0];
            if (tc.type !== "function") {
              throw new Error(`Unsupported tool call type: ${tc.type}`);
            }
            responseContent.push({
               type: "tool_use",
               id: tc.id,
               name: tc.function.name,
               input: parseToolInput(tc.function.arguments),
            });
         }
      } else if (anthropic) {
        const response = await meter(config, [SYSTEM_PROMPT, TOOL_DEFINITIONS, messages], 1024, () => anthropic.messages.create({
          model,
          max_tokens: 1024,
          system: [
            {
              type: "text",
              text: SYSTEM_PROMPT,
              cache_control: { type: "ephemeral" },
            },
          ],
          tools: tagToolsWithCache(TOOL_DEFINITIONS),
          messages: messagesWithRollingCache(messages),
        }).catch(() => { throw new Error("AI request failed. Check the model and tool support in Settings."); }));

        responseContent = response.content.flatMap((block): AgentResponseBlock[] => {
          if (block.type === "text") {
            return [{ type: "text", text: block.text }];
          }
          if (block.type === "tool_use") {
            return [
              {
                type: "tool_use",
                id: block.id,
                name: block.name,
                input: block.input,
              },
            ];
          }
          return [];
        });
        inputTokens = response.usage.input_tokens || 0;
        cacheWriteTokens = response.usage.cache_creation_input_tokens || 0;
        cacheReadTokens = response.usage.cache_read_input_tokens || 0;
        outputTokens = response.usage.output_tokens || 0;
        if (Object.hasOwn(MODEL_PRICING, model)) totalCost += priceUsage(response.usage, model);
      }

      totalTokensIn += inputTokens + cacheWriteTokens + cacheReadTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalCacheWriteTokens += cacheWriteTokens;
      totalTokensOut += outputTokens;

      const toolUseBlock = responseContent.find((b) => b.type === "tool_use") as
        | Anthropic.ToolUseBlock
        | undefined;
      const thoughtBlock = responseContent.find((b) => b.type === "text") as
        | Anthropic.TextBlock
        | undefined;
      const thought = thoughtBlock?.text?.trim() || "";

      if (!toolUseBlock) {
        // Model returned plain text without a tool call — treat as soft fail.
        trace.push({
          iteration,
          thought,
          tool: "(none)",
          args: {},
          ok: false,
          error: "Model did not invoke a tool; aborting.",
        });
        throw new Error("Model returned no tool call");
      }

      // Append assistant turn — but only keep the single tool_use we'll
      // execute. If Claude emits multiple tool_use blocks in one response
      // (parallel tool use), pushing them all without matching tool_result
      // blocks makes the next API call fail with a 400. We collapse to the
      // first tool_use plus any leading thought text.
      const trimmedAssistantContent: Anthropic.ContentBlockParam[] = [];
      for (const block of responseContent) {
        if (block.type === "text") {
          trimmedAssistantContent.push(block);
        } else if (block.type === "tool_use" && block.id === toolUseBlock.id) {
          trimmedAssistantContent.push(block);
          break;
        }
      }
      messages.push({ role: "assistant", content: trimmedAssistantContent });

      const tool = toolUseBlock.name;
      const args = (toolUseBlock.input as Record<string, unknown>) || {};

      // Terminal tools — handled outside the per-iteration try/catch so a
      // throw can't be confused with a recoverable tool error.
      if (tool === "done") {
        if (failedCheck || capturedSteps.at(-1)?.action !== "assert") {
          trace.push({ iteration, thought, tool, args, ok: false, error: "Missing successful final assertion." });
          throw new Error("The agent stopped without verifying the goal. A passing final assertion is required.");
        }
        completed = true;
        trace.push({ iteration, thought, tool, args, ok: true });
        finalScreenshot = await captureViewportScreenshot(page);
        break;
      }
      if (tool === "failed") {
        trace.push({ iteration, thought, tool, args, ok: true });
        finalScreenshot = await captureViewportScreenshot(page);
        throw new Error(`Agent gave up: ${(args.reason as string) || "unspecified"}`);
      }

      let toolResult: { content: string; isError?: boolean } = { content: "" };

      try {
        if (tool === "navigate") {
          const url = String(args.url ?? "");
          if (!url) throw new Error("navigate: url is required");
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
          // Give SPA shells a moment to hydrate before we snapshot.
          await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
          recordStep(buildStep("navigate", "body", url, { url }));
          lastSnapshot = await snapshotPage(page);
          toolResult = { content: formatSnapshot(lastSnapshot) };
        } else if (tool === "click" || tool === "type") {
          if (!lastSnapshot) {
            throw new Error("No page snapshot available; call navigate first");
          }
          const idx = Number(args.elementIndex);
          const target = lastSnapshot.elements[idx];
          if (!target) {
            toolResult = {
              isError: true,
              content: `No element at index ${idx}. The latest snapshot has ${lastSnapshot.elements.length} elements.`,
            };
          } else if (tool === "click") {
            await page.locator(target.selector).first().click({ timeout: 8000 });
            await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
            recordStep(
              buildStep("click", target.selector, target.tag, {
                accessible_name: target.name,
                role: target.role || undefined,
              }),
            );
            lastSnapshot = await snapshotPage(page);
            toolResult = { content: formatSnapshot(lastSnapshot) };
          } else {
            const text = String(args.text ?? "");
            await page.locator(target.selector).first().fill(text, { timeout: 8000 });
            recordStep(
              buildStep("input", target.selector, target.tag, {
                value: text,
                accessible_name: target.name,
                role: target.role || undefined,
              }),
            );
            lastSnapshot = await snapshotPage(page);
            toolResult = { content: formatSnapshot(lastSnapshot) };
          }
        } else if (tool === "assert_text") {
          failedCheck = true;
          const assertion = await captureTextAssertion(page, `ai_${iteration}_assert`, args.text);
          recordStep(assertion);
          failedCheck = false;
          toolResult = { content: "Assertion passed. The expected text is visible on the page." };
        } else {
          toolResult = { isError: true, content: `Unknown tool: ${tool}` };
        }

        trace.push({ iteration, thought, tool, args, ok: !toolResult.isError });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        trace.push({ iteration, thought, tool, args, ok: false, error: message });
        toolResult = { isError: true, content: `Error: ${message}` };
      }

      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: toolUseBlock.id,
            content: toolResult.content,
            is_error: toolResult.isError,
          },
        ],
      });
    }

    if (!cancelled && !completed) throw new Error("The agent reached its step limit before completing the test.");
    // Keep original environment tokens in storage. They resolve only at replay.
    const finalSteps = cancelled && !capturedSteps.length ? [] : generatedSteps(capturedSteps, cancelled);

    // Persist the rrweb event stream alongside the generation row. We key
    // the blob by the generation id; the accept route migrates it to a
    // FlowSnapshot row when the user saves the flow.
    console.log(`[flow-agent] generation ${generationId} captured ${rrwebEvents.length} rrweb events, ${stepCheckpoints.length} checkpoints`);
    let snapshotMeta:
      | { blobPath: string; byteSize: number; durationMs: number; checkpoints: string }
      | null = null;
    if (rrwebEvents.length > 0) {
      try {
        const eventsJson = JSON.stringify(rrwebEvents);
        const stored = await writeSnapshot(
          generation.workspaceId,
          `gen-${generationId}`,
          eventsJson,
        );
        snapshotMeta = {
          blobPath: stored.blobPath,
          byteSize: stored.byteSize,
          durationMs: eventStreamDurationMs(rrwebEvents),
          checkpoints: JSON.stringify(stepCheckpoints),
        };
      } catch (err) {
        console.warn(`[flow-agent] failed to write snapshot:`, err);
      }
    }

    await prisma.flowGeneration.update({
      where: { id: generationId },
      data: {
        status: cancelled ? "cancelled" : "succeeded",
        steps: JSON.stringify(finalSteps),
        trace: JSON.stringify(trace),
        tokensIn: totalTokensIn,
        tokensOut: totalTokensOut,
        cacheReadTokens: totalCacheReadTokens,
        cacheWriteTokens: totalCacheWriteTokens,
        costUsd: totalCost,
        finalScreenshot,
        snapshotBlobPath: snapshotMeta?.blobPath ?? null,
        snapshotByteSize: snapshotMeta?.byteSize ?? null,
        snapshotDurationMs: snapshotMeta?.durationMs ?? null,
        snapshotCheckpoints: snapshotMeta?.checkpoints ?? null,
        finishedAt: new Date(),
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[flow-agent] generation ${generationId} failed:`, message);
    await prisma.flowGeneration.update({
      where: { id: generationId },
      data: {
        status: "failed",
        error: message.slice(0, 1000),
        steps: JSON.stringify(capturedSteps),
        trace: JSON.stringify(trace),
        tokensIn: totalTokensIn,
        tokensOut: totalTokensOut,
        cacheReadTokens: totalCacheReadTokens,
        cacheWriteTokens: totalCacheWriteTokens,
        costUsd: totalCost,
        finalScreenshot,
        finishedAt: new Date(),
      },
    });
  } finally {
    if (browser) {
      try { await browser.close(); } catch {}
    }
  }
}

/**
 * Resilient browser-launch chain.
 *
 * The bundled chromium-headless-shell occasionally fails its cold-start
 * handshake on Windows. We try four paths in order, falling through on any
 * launch error:
 *
 *  1. Bundled chromium (Playwright default — headless-shell variant)
 *  2. Bundled chromium, retried after a short backoff
 *  3. System Chrome installation (`channel: 'chrome'`)
 *  4. System Edge installation (`channel: 'msedge'`)
 *
 * This means a user with Chrome or Edge installed never sees a hard failure
 * even if Playwright's bundled binary is corrupt or being scanned by
 * antivirus.
 */
async function launchBrowserWithRetry(): Promise<Browser> {
  type Attempt = { label: string; opts: Parameters<typeof chromium.launch>[0] };
  const attempts: Attempt[] = [
    { label: "bundled chromium", opts: { headless: true } },
    { label: "bundled chromium (retry)", opts: { headless: true } },
    { label: "system Chrome", opts: { headless: true, channel: "chrome" } },
    { label: "system Edge", opts: { headless: true, channel: "msedge" } },
  ];

  let lastError: unknown = null;
  for (let i = 0; i < attempts.length; i += 1) {
    const attempt = attempts[i];
    try {
      const browser = await chromium.launch(attempt.opts);
      if (i > 0) {
        console.log(`[flow-agent] browser launch succeeded via ${attempt.label}`);
      }
      return browser;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[flow-agent] launch via ${attempt.label} failed: ${msg.slice(0, 200)}`);
      // brief backoff between bundled attempts; channel attempts run immediately
      if (i === 0) await new Promise((r) => setTimeout(r, 1500));
    }
  }

  const detail = lastError instanceof Error ? lastError.message.slice(0, 200) : "";
  throw new Error(
    `Failed to launch any headless browser after four attempts. ` +
      `Last error: ${detail || "unknown"}. ` +
      "Try running `npx playwright install chromium`, or install Chrome/Edge.",
  );
}

async function captureViewportScreenshot(page: Page): Promise<string | null> {
  try {
    const buf = await page.screenshot({ type: "jpeg", quality: 60, fullPage: false, timeout: 5000 });
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

function buildStep(
  action: string,
  selector: string,
  tagOrUrl: string,
  extras: Partial<FlowStep>,
): FlowStep {
  return {
    id: `ai_${Math.random().toString(36).slice(2, 10)}`,
    action,
    selector,
    tag_name: tagOrUrl,
    timestamp: Date.now(),
    url: extras.url || "",
    source: "ai",
    ...extras,
  } as FlowStep;
}
