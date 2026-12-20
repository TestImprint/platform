import type { FlowStep } from "../../src/lib/runner/types";

export type SampleContext = {
  workspaceId: string;
  userId: string;
  now: Date;
  id: (key: string) => string;
  members: { qa: string; engineer: string; viewer: string };
  flows: Record<string, { id: string; name: string; steps: FlowStep[] }>;
  cases: Record<string, { id: string; flowKey?: string }>;
  suites: Record<string, string>;
  environments: Record<string, string>;
  profiles: Record<string, string>;
  runs: Record<string, string>;
  artifacts?: { visualApproved: string; visualPending: string; visualDiff: string; checkout: string; login: string; mobile: string; visualPixels: number; visualPercent: number };
};
