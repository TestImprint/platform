import type { AIProvider } from "./ai-settings";

export type Rate = { input: number; output: number };
export type Budget = {
  tokenLimit: number;
  dollarLimit: number;
  rates: Partial<Record<AIProvider, Rate>>;
};
export type UsageRow = {
  provider: AIProvider;
  model: string;
  input: number;
  output: number;
  requests: number;
  failures: number;
  estimated: number;
  unpriced: number;
  dollars: number;
};
export type Usage = {
  period: string;
  rows: UsageRow[];
  reserved: number;
  reservedDollars: number;
  budget: Budget;
  version: number;
};
export type SuggestedStep = { instruction: string; expectedResult: string | null };
export type Candidate = { title: string; steps: SuggestedStep[] };
export type SourceCase = { id: string; title: string; steps: SuggestedStep[] };
export type CleanupResult = { original: SourceCase; proposed: Candidate; warnings: string[] };
export type Gap = { title: string; reason: string; relatedIds: string[] };
export type Analysis = { gaps: Gap[]; compared: {id: string; title: string}[]; total: number };
export const languages = ["Playwright", "Pytest", ".NET"] as const;
export type Language = typeof languages[number];
export type Automation = { filename: string; source: string; warnings: string[] };
export type RunOption = { id: string; status: string; createdAt: string; flow: { name: string } };
export type RunAnswer = { answer: string; evidence: string[]; nextStep: string };
