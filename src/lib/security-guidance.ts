import type { AIProvider } from "./ai-settings";
import type { SecurityReportSummary } from "./security-reports";

export type GuidancePreview = {
  version: number;
  evidence: {
    format: SecurityReportSummary["format"];
    severity: SecurityReportSummary["findings"][number]["severity"];
    category: string;
  };
  local: string;
  destination: { provider: AIProvider; model: string } | null;
  pilot: { optedIn: boolean; available: boolean; paused: boolean; owner: boolean } | null;
};
export type Guidance = { reason: string; action: string; verification: string };
