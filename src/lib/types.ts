/** Shared API response types for the TestImprint platform. */

export type FlowSummary = {
  projectId?: string | null;
  id: string;
  name: string;
  source: string;
  stepCount: number;
  createdAt: string;
};

export type FlowLibraryItem = FlowSummary & {
  type: "Browser" | "API" | "Hybrid" | "Mobile" | "External";
  externalTestKey: string | null;
  suites: { id: string; name: string }[];
  /** Up to ten recent runs, newest first. */
  runs: {
    id: string;
    status: string;
    createdAt: string;
    duration: number | null;
    environment: string | null;
    browser: string | null;
  }[];
};

export type RunSummary = {
  id: string;
  status: string;
  targetUrl: string;
  environment: string;
  browser: string;
  deviceProfileKey: string;
  deviceConfig: string;
  environmentId: string | null;
  triggerSource: string;
  executionMode: string;
  privateLocationId: string | null;
  suiteScheduleId: string | null;
  duration: number | null;
  createdAt: string;
  finishedAt: string | null;
  flowId: string;
  suiteId: string | null;
  flow?: { name: string; source: string; projectId?: string | null };
  suite?: { name: string } | null;
  privateLocation?: { name: string } | null;
  _count?: { stepResults: number };
};

/** Shape used by the dashboard: flattens nested `flow.name`/`suite.name`. */
export type RunListItem = RunSummary & {
  flowName: string;
};

export type SuiteSummary = {
  projectId?: string | null;
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: { suiteFlows: number; runs: number };
};

export type PrivateLocationSummary = {
  id: string;
  name: string;
  active: boolean;
  connectorName: string | null;
  status: string;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: { runs: number; suiteSchedules: number };
};

export type HealSuggestion = {
  id: string;
  runId: string;
  flowId: string;
  stepIndex: number;
  stepId: string;
  originalSelector: string;
  suggestedSelector: string;
  confidence: number;
  reasoning: string;
  status: "pending" | "approved" | "rejected";
  reviewedAt: string | null;
  createdAt: string;
  flow?: { name: string };
  run?: { targetUrl: string; createdAt: string };
};

export type DashboardStats = {
  totalRuns: number;
  passedRuns: number;
  failedRuns: number;
  pendingHeals: number;
  approvedHeals: number;
  rejectedHeals: number;
  suiteCount: number;
  flowCount: number;
};

export type RunAnalyticsBucket = {
  date: string;
  passed: number;
  failed: number;
  error: number;
  avgDuration: number;
};

export type TestCaseResultSummary = {
  status: string;
  createdAt: string;
};

export type TestCaseResultDetail = TestCaseResultSummary & {
  id: string;
  notes: string | null;
  run?: { id: string; status: string; targetUrl: string } | null;
};

export type TestCaseSummary = {
  projectId?: string | null;
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  tags: string;
  severity: string | null;
  type: string | null;
  layer: string | null;
  isFlaky: boolean;
  behavior: string | null;
  automationStatus: string | null;
  muted: boolean;
  preConditions: string | null;
  postConditions: string | null;
  flowId: string | null;
  flow?: { name: string } | null;
  _count?: { steps: number };
  latestResult?: TestCaseResultSummary | null;
  createdAt: string;
  updatedAt: string;
};

export type TestCaseDetail = TestCaseSummary & {
  externalId?: string | null;
  qaseCaseId?: number | null;
  steps: {
    id: string;
    position: number;
    instruction: string;
    expectedResult: string | null;
    qaseDepth?: number | null;
  }[];
  results: TestCaseResultDetail[];
};

export type TestCaseCoverage = {
  total: number;
  passing: number;
  failing: number;
  untested: number;
};
