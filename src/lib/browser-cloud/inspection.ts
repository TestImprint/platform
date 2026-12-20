import type { BrowserExecutionContext } from "./context";

export type InspectionTarget =
  | { kind: "selector"; selector: string; executionContext?: BrowserExecutionContext; url?: string }
  | { kind: "point"; x: number; y: number }
  | { kind: "range"; x: number; y: number; endX: number; endY: number };

export type InspectionRect = { x: number; y: number; width: number; height: number };

export type InspectionResult = {
  status: "match" | "missing" | "invalid" | "offscreen" | "wrong-tab" | "wrong-page" | "unavailable";
  selector: string;
  count: number;
  rects: InspectionRect[];
  textRects?: InspectionRect[];
  tag?: string;
  text?: string;
  advice?: { suggestion?: string; positional?: boolean; multiple?: boolean };
  executionContext?: BrowserExecutionContext;
};

export type InspectionRequest = { type: "inspect"; requestId: number; target: InspectionTarget };
export type InspectionMessage = { type: "inspection"; requestId: number; result: InspectionResult };
