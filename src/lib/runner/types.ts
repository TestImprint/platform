import type { MobileStepDefinition } from "../mobile/types";
import type { AdvancedStepDefinition } from "./advanced-types";
export type FlowStep = {
  browserContext?: import("../browser-cloud/context").BrowserContextAction;
  executionContext?: import("../browser-cloud/context").BrowserExecutionContext;
  webauthn?: import("../browser-cloud/webauthn").WebAuthnAction;
  id: string;
  action: string;
  selector: string;
  value?: string;
  tag_name: string;
  text_content?: string;
  timestamp: number;
  url: string;
  source: string;
  assertion_type?: string;
  capture_name?: string;
  role?: string;
  accessible_name?: string;
  sensitive?: boolean;
  api?: ApiRequestDefinition;
  mobile?: MobileStepDefinition;
  advanced?: AdvancedStepDefinition;
};

export type ApiJsonAssertion = {
  path: string;
  operator: "equals" | "contains" | "exists" | "type";
  value?: unknown;
};

export type ApiXmlAssertion = {
  path: string;
  operator: "exists" | "equals" | "contains";
  value?: string;
};

export type ApiRequestDefinition = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  assertions?: {
    status?: number | number[];
    json?: ApiJsonAssertion[];
    schema?: Record<string, unknown>;
    xml?: ApiXmlAssertion[];
    namespaces?: Record<string, string>;
    soapFault?: "reject" | "expect";
  };
  captures?: Array<{ name: string; path: string; source?: "json" | "header" | "status"; secret?: boolean }>;
};

export type ApiStepResult = {
  method: string;
  url: string;
  status: number;
  durationMs: number;
  request: { headers: Record<string, string>; body?: string };
  response: { headers: Record<string, string>; body: string; bodyTruncated: boolean };
  assertions: Array<{ label: string; passed: boolean; message?: string }>;
};

export type StepStatus = "pending" | "passed" | "failed" | "healed" | "skipped";
export type RunStatus = "pending" | "running" | "passed" | "failed" | "error";

export type HealResult = {
  suggestedSelector: string;
  confidence: number;
  reasoning: string;
  domSnapshot?: string;
};
