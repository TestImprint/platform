import type { FlowStep } from "../runner/types";
import type { PlatformCheck } from "./platform-checks";

export const AUTOMATION_TARGETS = ["playwright-ts", "playwright-java-junit", "pest-browser", "pest-laravel-api", "appium-ts"] as const;
export type AutomationTarget = typeof AUTOMATION_TARGETS[number];
export type AutomationDefinition = {
  schemaVersion: 1;
  flow: { id: string; name: string; definitionHash: string; revisionId?: string; revision?: number };
  /** Already expanded by the server, including stable setup/dependency/fragment/teardown IDs. */
  steps: FlowStep[];
  networkMocks?: unknown[];
  runnerLab?: unknown;
  qualityPolicy?: Record<string, unknown>;
  dependencies?: unknown[]; fragments?: unknown[];
};
export type AutomationGenerationInput = {
  target: AutomationTarget; definition: AutomationDefinition;
  /** Values are intentionally ignored, including values accidentally supplied by a caller. */
  environment?: { baseUrl?: string; variables?: Array<{ key: string; isSecret?: boolean; value?: string }> };
  deviceProfile?: Record<string, unknown>;
  options?: { browser?: "chromium" | "firefox" | "webkit"; buildTool?: "maven" | "gradle"; generationId?: string; includePlatformPolicies?: boolean };
};
export type CapabilityIssue = { code: string; message: string; stepId?: string; stepIndex?: number };
export type CapabilityReport = { supported: boolean; issues: CapabilityIssue[]; warnings: string[]; platformChecks: PlatformCheck[] };
export type GeneratedFile = { path: string; content: string };
export type AutomationGenerationResult = {
  target: AutomationTarget; files: GeneratedFile[]; capability: CapabilityReport;
  metadata: { flowId: string; definitionHash: string; revisionId?: string; generationId?: string; environmentVariables: string[] };
  commands: string[];
};
export type PreparedProject = {
  resources?: { networkMocks: unknown[]; runnerLab?: unknown };
  input: AutomationGenerationInput; steps: FlowStep[]; hasBrowser: boolean; hasApi: boolean; browser: "chromium" | "firefox" | "webkit";
  bindings: Record<string, { environmentName: string; secret: boolean; required: boolean }>;
  requiredEnvironment: string[]; secretEnvironment: string[]; className: string; testName: string;
  capability: CapabilityReport; metadata: AutomationGenerationResult["metadata"];
};

// Exact, verified releases. Dependency registries are checked by the runtime regression.
export const GENERATED_VERSIONS = { playwright: "1.64.0", junit: "6.1.3", gson: "2.13.2", pest: "5.2.1", pestBrowser: "5.2.0", illuminateHttp: "13.23.0", ajv: "8.20.0", typescript: "5.9.3", surefire: "3.5.4", compiler: "3.14.1", exec: "3.5.1", gradle: "9.2.1" } as const;
