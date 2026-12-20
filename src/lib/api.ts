import { inProject, type ProjectId } from "./projects";
import { queryOptions } from '@tanstack/react-query';
import { fetchJson } from './fetch-json';
import type {
  FlowLibraryItem,
  FlowSummary,
  RunSummary,
  RunAnalyticsBucket,
  TestCaseSummary,
  HealSuggestion,
  DashboardStats,
  SuiteSummary,
  PrivateLocationSummary,
} from './types';
import type { FlowStep } from './runner/types';
import type { SecurityCheck, SecurityMode, VulnerabilityThreshold } from './security-policy';
import type { PermissionOverrides, WorkspacePermission, WorkspaceRole } from './permissions';

export const apiQueryKeys = {
  flows: {
    all: ['flows'] as const,
    detail: (id: string) => ['flows', id] as const,
  },
} as const;

/* ── Flows ── */
export const flowsQueryOptions = (params?: { limit?: number; status?: string }) => {
  const sp = new URLSearchParams();
  if (params?.limit) sp.set('limit', String(params.limit));
  if (params?.status) sp.set('status', params.status);
  
  const qs = sp.toString();
  return queryOptions({
    queryKey: ['flows', params],
    queryFn: () => fetchJson<FlowSummary[]>(`/api/flows${qs ? `?${qs}` : ''}`),
  });
};

export const flowLibraryQueryOptions = (workspaceId?: string, projectId?: ProjectId) =>
  queryOptions({
    queryKey: ['flows', 'library', workspaceId, { projectId }],
    queryFn: ({ signal }) => fetchJson<FlowLibraryItem[]>(inProject('/api/flows?view=library', projectId), {
      signal,
      headers: workspaceId ? { 'X-Workspace': workspaceId } : undefined,
    }),
    staleTime: 4000,
    refetchInterval: (query) => query.state.data?.some(flow =>
      flow.runs.some(run => ['pending', 'running', 'preparing'].includes(run.status))
    ) ? 4000 : 30000,
  });

export const flowQueryOptions = (id: string) =>
  queryOptions({
    queryKey: apiQueryKeys.flows.detail(id),
    queryFn: () => fetchJson(`/api/flows/${id}`),
  });

/* ── Runs ── */
export type RunsFilters = {
  projectId?: ProjectId;
  limit?: number;
  flowId?: string;
  suiteId?: string;
  status?: string;
  triggerSource?: string;
  executionMode?: string;
  search?: string;
};

export const runsQueryOptions = (params?: RunsFilters) =>
  queryOptions({
    queryKey: ['runs', params],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (params?.limit) sp.set('limit', String(params.limit));
      if (params?.flowId) sp.set('flowId', params.flowId);
      if (params?.suiteId) sp.set('suiteId', params.suiteId);
      if (params?.status) sp.set('status', params.status);
      if (params?.triggerSource) sp.set('triggerSource', params.triggerSource);
      if (params?.executionMode) sp.set('executionMode', params.executionMode);
      if (params?.search) sp.set('search', params.search);
      const qs = sp.toString();
      return fetchJson<RunSummary[]>(inProject(`/api/runs${qs ? `?${qs}` : ''}`, params?.projectId));
    },
  });

export const runQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['runs', id],
    queryFn: () => fetchJson(`/api/runs/${id}`),
  });

/* ── Run Analytics ── */
export const analyticsQueryOptions = (days = 30) =>
  queryOptions({
    queryKey: ['runs', 'analytics', days],
    queryFn: () => fetchJson<RunAnalyticsBucket[]>(`/api/runs/analytics?days=${days}`),
  });

/* ── Test Cases ── */
export const testCasesQueryOptions = (params?: { projectId?: ProjectId; limit?: number; offset?: number; status?: string; priority?: string; tag?: string; search?: string }) => {
  const sp = new URLSearchParams();
  if (params?.status) sp.set('status', params.status);
  if (params?.priority) sp.set('priority', params.priority);
  if (params?.tag) sp.set('tag', params.tag);
  if (params?.limit) sp.set('limit', String(params.limit));
  if (params?.offset) sp.set('offset', String(params.offset));
  if (params?.search) sp.set('search', params.search);
  const qs = sp.toString();
  return queryOptions({
    queryKey: ['test-cases', params],
    queryFn: () => fetchJson<TestCaseSummary[]>(inProject(`/api/test-cases${qs ? `?${qs}` : ''}`, params?.projectId)),
  });
};

export const testCaseQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['test-cases', id],
    queryFn: () => fetchJson(`/api/test-cases/${id}`),
  });

export const testCaseCoverageQueryOptions = (projectId?: ProjectId) =>
  queryOptions({
    queryKey: ['test-cases', 'coverage', { projectId }],
    queryFn: () => fetchJson<import('./types').TestCaseCoverage>(inProject('/api/test-cases/coverage', projectId)),
  });

/* ── Suites ── */
export const suitesQueryOptions = (projectId?: ProjectId) =>
  queryOptions({
    queryKey: ['suites', { projectId }],
    queryFn: () => fetchJson<SuiteSummary[]>(inProject('/api/suites', projectId)),
  });

export const suiteQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['suites', id],
    queryFn: () => fetchJson(`/api/suites/${id}`),
  });

/* ── Healing ── */
export const healingQueryOptions = (projectId?: ProjectId) =>
  queryOptions({
    queryKey: ['healing', { projectId }],
    queryFn: () => fetchJson<HealSuggestion[]>(inProject('/api/healing', projectId)),
  });

/* ── Stats ── */
export const statsQueryOptions = () =>
  queryOptions({
    queryKey: ['stats'],
    queryFn: () => fetchJson<DashboardStats>('/api/stats'),
  });

/* ── Locations ── */
export const locationsQueryOptions = () =>
  queryOptions({
    queryKey: ['locations'],
    queryFn: () => fetchJson<PrivateLocationSummary[]>('/api/locations'),
  });

/* ── Quality Center ── */
export type QualityPolicy = {
  retryLimit: number;
  retryOnlyFlaky: boolean;
  flakeThreshold: number;
  autoQuarantine: boolean;
  visualThreshold: number;
  requireVisualApproval: boolean;
  accessibilityEnabled: boolean;
  accessibilityStandard: "wcag2a" | "wcag2aa" | "wcag21aa" | "wcag22aa";
  performanceEnabled: boolean;
  performanceBudgets: Record<string, number>;
  securityMode: SecurityMode;
  securityChecks: SecurityCheck[];
  vulnerabilityThreshold?: VulnerabilityThreshold;
  retentionDays: number;
};

export type QualityOverview = {
  periodDays: number;
  scorecard: {
    totalRuns: number;
    passed: number;
    failed: number;
    passRate: number;
    averageDuration: number;
    pendingVisual: number;
    flakyCases: number;
    quarantinedRuns: number;
    accessibilityViolations: number;
    budgetFailures: number;
  };
  clusters: Array<{
    id: string;
    title: string;
    category: string;
    status: string;
    occurrences: number;
    lastSeenAt: string;
  }>;
  recentAudits: Array<{
    id: string;
    action: string;
    actorEmail: string | null;
    targetType: string;
    createdAt: string;
  }>;
  agents: Array<{
    id: string;
    name: string;
    status: string;
    version: string | null;
    capabilities: string[];
    maxConcurrency: number;
    currentJobs: number;
    lastSeenAt: string | null;
  }>;
  policy: QualityPolicy;
};

export type VisualReviewPage = {
  items: Array<{
    id: string;
    environment: string;
    browser: string;
    createdAt: string;
    flow: { id: string; name: string };
    stepResults: Array<{
      id: string;
      stepId: string;
      stepIndex: number;
      action: string;
      selector: string;
      diffPercent: number | null;
      visualStatus: string;
    }>;
  }>;
  nextCursor: string | null;
};

export type FailureClusterPage = {
  counts?: { open: number; acknowledged: number; resolved: number; ignored: number };
  items: Array<{
    id: string;
    title: string;
    category: string;
    status: string;
    occurrences: number;
    firstSeenAt: string;
    lastSeenAt: string;
    assigneeId: string | null;
    priority: "critical" | "high" | "medium" | "low";
    issueUrl: string | null;
    notes: string;
    resolutionRunId: string | null;
    resolutionEvidence: Array<{ runId: string; browser: string; environment: string; targetUrl: string; deviceProfileKey?: string }>;
    resolvedAt: string | null;
    reopenedAt: string | null;
    runs: Array<{
      id: string;
      status: string;
      environment: string;
      browser: string;
      deviceProfileKey: string;
      environmentId: string | null;
      targetUrl: string;
      createdAt: string;
      flow: { id: string; name: string };
    }>;
  }>;
  nextCursor: string | null;
};

export type FlowFragment = {
  id: string;
  name: string;
  description: string | null;
  steps: FlowStep[];
  version: number;
  updatedAt: string;
};

export type TestDataSet = {
  id: string;
  name: string;
  columns: string[];
  rowCount: number;
  updatedAt: string;
};

export const qualityOverviewQueryOptions = () =>
  queryOptions({
    queryKey: ['quality', 'overview'],
    queryFn: () => fetchJson<QualityOverview>('/api/quality/overview'),
    staleTime: 30_000,
  });

export const visualReviewsQueryOptions = (projectId?: ProjectId) =>
  queryOptions({
    queryKey: ['quality', 'visual-reviews', { projectId }],
    queryFn: () => fetchJson<VisualReviewPage>(inProject('/api/quality/visual-reviews', projectId)),
  });

export const failureClustersQueryOptions = (filters?: {
  projectId?: ProjectId;
  status?: string;
  mine?: boolean;
  unassigned?: boolean;
  priority?: string;
  search?: string;
  cursor?: string;
  counts?: boolean;
  workspaceId?: string;
}) =>
  queryOptions({
    queryKey: ['quality', 'clusters', filters],
    queryFn: (context) => {
      const params = new URLSearchParams();
      if (filters?.status) params.set('status', filters.status);
      if (filters?.mine) params.set('mine', 'true');
      if (filters?.unassigned) params.set('unassigned', 'true');
      if (filters?.priority) params.set('priority', filters.priority);
      if (filters?.search) params.set('search', filters.search);
      if (filters?.cursor) params.set('cursor', filters.cursor);
      if (filters?.counts) params.set('counts', 'true');
      return fetchJson<FailureClusterPage>(inProject(`/api/quality/clusters?${params}`, filters?.projectId), {
        signal: context?.signal,
        headers: filters?.workspaceId ? { 'X-Workspace': filters.workspaceId } : undefined,
      });
    },
  });

export const flowFragmentsQueryOptions = () =>
  queryOptions({
    queryKey: ['quality', 'fragments'],
    queryFn: () => fetchJson<FlowFragment[]>('/api/quality/fragments'),
  });

export const dataSetsQueryOptions = () =>
  queryOptions({
    queryKey: ['quality', 'datasets'],
    queryFn: () => fetchJson<TestDataSet[]>('/api/quality/datasets'),
  });

/* ── Onboarding ── */
export type OnboardingStatus = {
  hasFlow: boolean;
  hasRun: boolean;
  hasAssertion: boolean;
  hasPassedRun: boolean;
  hasEnvironment: boolean;
  hasIntegration: boolean;
  hasApiKey: boolean;
  hasDemoData: boolean;
  dismissedAt: string | null;
  latestFlow: { id: string; name: string; hasAssertion: boolean } | null;
  lastRun: { id: string; status: string; flowId: string; error: string | null } | null;
  activation: {
    firstFlowAt: string | null;
    firstRunAt: string | null;
    firstPassedAt: string | null;
    timeToFirstPassMs: number | null;
    events: Array<{ name: string; createdAt: string }>;
  };
};

export const onboardingQueryOptions = () =>
  queryOptions({
    queryKey: ['onboarding'],
    queryFn: () => fetchJson<OnboardingStatus>('/api/onboarding/status'),
    refetchInterval: 5000,
  });

/* ── Integrations (outbound webhooks) ── */
export type Integration = {
  id: string;
  name: string;
  type: "generic" | "slack" | "discord" | "pagerduty" | "email" | "github";
  url: string;
  events: string[];
  enabled: boolean;
  defaultRepo: string | null;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: "ok" | "failed" | null;
  createdAt: string;
};

export type IntegrationDelivery = {
  id: string;
  event: string;
  statusCode: number | null;
  responseBody: string | null;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
};

export const integrationsQueryOptions = () =>
  queryOptions({
    queryKey: ['integrations'],
    queryFn: () => fetchJson<Integration[]>('/api/integrations'),
  });

export const integrationDeliveriesQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['integrations', id, 'deliveries'],
    queryFn: () => fetchJson<IntegrationDelivery[]>(`/api/integrations/${id}/deliveries`),
  });

/* ── API Keys ── */
export type ApiKeyRecord = {
  id: string;
  name: string;
  prefix: string;
  scopes: string;
  lastUsedAt: string | null;
  createdAt: string;
};

export const apiKeysQueryOptions = () =>
  queryOptions({
    queryKey: ['api-keys'],
    queryFn: () => fetchJson<ApiKeyRecord[]>('/api/auth/api-keys'),
  });

/* ── Flow snapshots (time-travel DOM scrubber) ── */
export type FlowSnapshotResponse = {
  id: string;
  events: unknown[]; // rrweb event stream
  stepCheckpoints: Array<{
    stepId: string;
    stepIndex: number;
    eventOffset: number;
  }>;
  durationMs: number;
  viewport: { width: number; height: number };
  recordedAt: string;
};

export const flowSnapshotQueryOptions = (flowId: string) =>
  queryOptions({
    queryKey: ['flow-snapshot', flowId],
    queryFn: async () => {
      const res = await fetch(`/api/flows/${flowId}/snapshot`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as FlowSnapshotResponse;
    },
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

/* ── Flow generation (AI authoring) ── */
export type FlowGeneration = {
  id: string;
  prompt: string;
  targetUrl: string;
  environmentId: string | null;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  error: string | null;
  model: string;
  steps: FlowStep[];
  trace: Array<{
    iteration: number;
    thought: string;
    tool: string;
    args: Record<string, unknown>;
    ok: boolean;
    error?: string;
  }>;
  finalScreenshot: string | null;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  savedFlowId: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export const flowGenerationQueryOptions = (id: string) =>
  queryOptions({
    queryKey: ['flow-generation', id],
    queryFn: () => fetchJson<FlowGeneration>(`/api/flows/generations/${id}`),
    refetchInterval: (query) => {
      const data = query.state.data as FlowGeneration | undefined;
      if (!data) return 2000;
      return data.status === 'pending' || data.status === 'running' ? 2000 : false;
    },
  });

/* ── Environments ── */
export type EnvironmentSummary = {
  id: string;
  name: string;
  label: string;
  baseUrl: string;
  isDefault: boolean;
  variableCount: number;
  createdAt: string;
  updatedAt: string;
};

export type EnvironmentVariable = {
  id: string;
  key: string;
  isSecret: boolean;
  value: string | null;
  preview: string | null;
  createdAt: string;
  updatedAt: string;
};

export const environmentsQueryOptions = () =>
  queryOptions({
    queryKey: ['environments'],
    queryFn: () => fetchJson<EnvironmentSummary[]>('/api/environments'),
  });

export const environmentVariablesQueryOptions = (environmentId: string) =>
  queryOptions({
    queryKey: ['environments', environmentId, 'variables'],
    queryFn: () => fetchJson<EnvironmentVariable[]>(`/api/environments/${environmentId}/variables`),
  });

/* ── Workspaces ── */
export type WorkspaceSummary = {
  id: string;
  name: string;
  slug: string;
  role: "owner" | "admin" | "editor" | "viewer";
  memberCount: number;
  createdAt: string;
  isOwner: boolean;
};

export type WorkspaceMember = {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  image: string | null;
  role: WorkspaceRole;
  permissionOverrides?: PermissionOverrides;
  permissions?: WorkspacePermission[];
  joinedAt: string;
};

export type WorkspaceInvitation = {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  createdAt: string;
};

export type InvitationPreview = {
  email: string;
  role: string;
  workspace: { name: string; slug: string };
  invitedBy: { email: string; name: string | null };
  expiresAt: string;
};

export const workspacesQueryOptions = () =>
  queryOptions({
    queryKey: ['workspaces'],
    queryFn: () => fetchJson<WorkspaceSummary[]>('/api/workspaces'),
  });

export const workspaceMembersQueryOptions = (workspaceId: string) =>
  queryOptions({
    queryKey: ['workspaces', workspaceId, 'members'],
    queryFn: () => fetchJson<WorkspaceMember[]>(`/api/workspaces/${workspaceId}/members`),
  });

export const workspaceInvitationsQueryOptions = (workspaceId: string) =>
  queryOptions({
    queryKey: ['workspaces', workspaceId, 'invitations'],
    queryFn: () => fetchJson<WorkspaceInvitation[]>(`/api/workspaces/${workspaceId}/invitations`),
  });

export const invitationPreviewQueryOptions = (token: string) =>
  queryOptions({
    queryKey: ['invitation', token],
    queryFn: () => fetchJson<InvitationPreview>(`/api/workspaces/invitations/${encodeURIComponent(token)}`, { cache: "no-store" }),
    gcTime: 0,
    retry: false,
  });

/* ── Schedules ── */
export type ScheduleSummary = {
  id: string;
  name: string | null;
  active: boolean;
  targetUrl: string;
  environmentId?: string | null;
  executionConfig?: string;
  environment: string;
  browser: string;
  intervalMinutes: number;
  nextRunAt: string;
  lastRunAt: string | null;
  webhookUrl?: string | null;
  privateLocationId: string | null;
  suiteId: string;
  suite: { id: string; name: string };
  privateLocation: { id: string; name: string } | null;
  createdAt: string;
};

export const schedulesQueryOptions = (workspaceId: string, projectId?: ProjectId) =>
  queryOptions({
    queryKey: ['schedules', workspaceId, { projectId }],
    queryFn: ({ signal }) => fetchJson<ScheduleSummary[]>(inProject('/api/schedules', projectId), {
      signal,
      headers: { 'X-Workspace': workspaceId },
    }),
  });

/* ── Flow Creation ── */
export async function createFlow(flowData: {
  name: string;
  steps: FlowStep[];
}) {
  const response = await fetch('/api/flows', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(flowData),
  });
  
  if (!response.ok) {
    throw new Error(`Failed to create flow: ${response.statusText}`);
  }
  
  return response.json();
}

/* ── Other API functions remain unchanged */
