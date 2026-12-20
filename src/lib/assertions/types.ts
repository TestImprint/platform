import { z } from "zod";

export const AssertionTypeSchema = z.enum(["visible", "url", "absent"]);
export type AssertionTypeName = z.infer<typeof AssertionTypeSchema>;

export const TrimmedSnapshotSchema = z.object({
  url: z.string(),
  title: z.string(),
  visibleText: z.string(),
  headings: z.array(z.string()),
  landmarks: z.array(
    z.object({
      tag: z.string(),
      text: z.string(),
      role: z.string().optional(),
    })
  ),
});
export type TrimmedSnapshot = z.infer<typeof TrimmedSnapshotSchema>;

// Server output shape from the LLM (before merging into FlowStep array).
export const ProposedAssertionSchema = z.object({
  assertion_type: AssertionTypeSchema,
  selector: z.string(),
  value: z.string(),
  afterStepIndex: z.number().int().nonnegative(),
  rationale: z.string().optional(),
}).refine((item) => item.assertion_type === "url" ? !!item.value.trim() : !!item.selector.trim(), {
  message: "A URL check requires a substring and an element check requires a selector.",
});
export type ProposedAssertion = z.infer<typeof ProposedAssertionSchema>;

// Request body for POST /api/flows/suggest-assertions
export const SuggestRequestSchema = z.object({
  steps: z.array(z.record(z.string(), z.unknown())),
  snapshots: z.record(z.string(), TrimmedSnapshotSchema),
});
export type SuggestRequest = z.infer<typeof SuggestRequestSchema>;

export const SuggestResponseSchema = z.object({
  assertions: z.array(ProposedAssertionSchema),
  droppedMalformed: z.number().int().nonnegative(),
});
export type SuggestResponse = z.infer<typeof SuggestResponseSchema>;

export const MAX_SNAPSHOT_BYTES = 10 * 1024;
export const MAX_VISIBLE_TEXT_CHARS = 4000;
export const MAX_HEADINGS = 20;
export const MAX_LANDMARKS = 50;
export const CHUNK_SIZE = 25;
