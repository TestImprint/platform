import { inProject, type ProjectId } from "../lib/projects";
import { failureClustersQueryOptions, runsQueryOptions, visualReviewsQueryOptions, type FailureClusterPage } from '@/lib/api';
import { planningQuery, type Readiness, type ReleaseDetail, type ReleaseSummary } from '@/lib/release-api';
import type { RunSummary } from '@/lib/types';

export type AssignedFailure = FailureClusterPage['items'][number];
export type QueueState = { loading: boolean; unavailable: boolean; partial: boolean };
export const RELEASE_CHECK_LIMIT = 6;
export const QUEUE_ROW_LIMIT = 5;
const priority = { critical: 0, high: 1, medium: 2, low: 3 };
const activePriority: Record<string, number> = { running: 0, pending: 1, preparing: 2 };
const timestamp = (value: string | null) => value ? Date.parse(value) || 0 : 0;

export function dashboardHomeQueries(workspaceId: string, userId: string, projectId?: ProjectId) {
  const open = failureClustersQueryOptions({ status: 'open', mine: true, projectId });
  const acknowledged = failureClustersQueryOptions({ status: 'acknowledged', mine: true, projectId });
  const visual = visualReviewsQueryOptions(projectId);
  const releases = planningQuery<ReleaseSummary[]>(inProject('/api/releases', projectId));
  const common = { enabled: Boolean(workspaceId && userId), staleTime: 30_000, retry: 1 };
  const key = <T,>(original: readonly T[]): Array<T | string> => [...original, 'dashboard-home', workspaceId, userId];
  return {
    open: { ...open, ...common, queryKey: key(open.queryKey), refetchInterval: 60_000 },
    acknowledged: { ...acknowledged, ...common, queryKey: key(acknowledged.queryKey), refetchInterval: 60_000 },
    visual: { ...visual, ...common, queryKey: key(visual.queryKey), refetchInterval: 60_000 },
    releases: { ...releases, ...common, queryKey: key(releases.queryKey) },
    active: ['running', 'pending', 'preparing'].map(status => {
      const query = runsQueryOptions({ status, limit: 5, projectId });
      return { ...query, ...common, queryKey: key(query.queryKey), refetchInterval: 15_000 };
    }),
  };
}

export function dashboardReleaseQuery(workspaceId: string, releaseId: string) {
  const query = planningQuery<ReleaseDetail>(`/api/releases/${encodeURIComponent(releaseId)}`);
  return { ...query, queryKey: [...query.queryKey, 'dashboard-home', workspaceId], staleTime: 60_000, retry: 1 };
}

export function queueState(queries: Array<{ isPending: boolean; isError: boolean; data?: unknown }>): QueueState {
  return { loading: queries.some(query => query.isPending), unavailable: queries.some(query => query.isError), partial: queries.some(query => query.data !== undefined) };
}

export function assignedFailures(items: AssignedFailure[], userId: string): AssignedFailure[] {
  return [...new Map(items.filter(item => item.assigneeId === userId && ['open', 'acknowledged'].includes(item.status)).map(item => [item.id, item])).values()]
    .sort((left, right) => priority[left.priority] - priority[right.priority] || timestamp(right.lastSeenAt) - timestamp(left.lastSeenAt));
}

export function activeRuns(items: RunSummary[]): RunSummary[] {
  return [...new Map(items.filter(item => Object.hasOwn(activePriority, item.status)).map(item => [item.id, item])).values()]
    .sort((left, right) => activePriority[left.status] - activePriority[right.status] || timestamp(left.createdAt) - timestamp(right.createdAt));
}

export function releaseScope(items: ReleaseSummary[]): ReleaseSummary[] {
  return items.filter(item => ['active', 'draft'].includes(item.status)).sort((left, right) => {
    const status = Number(left.status === 'draft') - Number(right.status === 'draft');
    const target = (left.targetDate ? timestamp(left.targetDate) : Infinity) - (right.targetDate ? timestamp(right.targetDate) : Infinity);
    return status || (Number.isNaN(target) ? 0 : target) || timestamp(right.createdAt) - timestamp(left.createdAt);
  }).slice(0, RELEASE_CHECK_LIMIT);
}

export function readinessReasons(value: Readiness): string[] {
  const reasons: string[] = [];
  if (value.total === 0) reasons.push('No cases selected');
  for (const [count, label] of [[value.failed, 'failed'], [value.blocked, 'blocked'], [value.stale, 'stale'], [value.pending, 'awaiting review'], [value.untested, 'untested'], [value.retest, 'to retest'], [value.skipped, 'skipped']] as const) {
    if (count > 0) reasons.push(`${count} ${label}`);
  }
  if (value.uncoveredRequirements) reasons.push(`${value.uncoveredRequirements} requirement${value.uncoveredRequirements === 1 ? '' : 's'} need${value.uncoveredRequirements === 1 ? 's' : ''} evidence`);
  return reasons.length ? reasons : value.ready ? ['Current evidence is passing'] : ['Readiness needs review'];
}

export function relativeTime(value: string): string {
  const time = timestamp(value);
  if (!time) return 'Time unavailable';
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60_000));
  return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
}
