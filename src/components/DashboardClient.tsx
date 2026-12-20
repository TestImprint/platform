import { useProjects } from "@/components/Projects";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { historyQuery } from "@/lib/run-history-query";
import OnboardingChecklist from "./OnboardingChecklist";
import { HostedUsage } from "./HostedUsage";
import {
  activeRuns,
  assignedFailures,
  dashboardHomeQueries,
  dashboardReleaseQuery,
  QUEUE_ROW_LIMIT,
  queueState,
  readinessReasons,
  relativeTime,
  releaseScope,
  RELEASE_CHECK_LIMIT,
} from "./dashboard-home";
import Icon from "./navbar/Icon";
import { titleCase } from "./run-history/presentation";
import Queue from "./dashboard/Queue";
import RunActivity from "./dashboard/RunActivity";
import RecentRuns from "./dashboard/RecentRuns";
import type { Period } from "./dashboard/activity";
import "./dashboard/dashboard.css";

function targetDate(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "No target date";
  return (
    "Target " +
    new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(
      new Date(value),
    )
  );
}

export default function DashboardClient() {
  const { user, isLoading: authLoading } = useAuth();
  const workspaceId = user?.activeWorkspace?.id || "";
  const userId = user?.id || "";
  const compact = !!user?.compactMode;
  const [days, setDays] = useState<Period>(7);
  const { projectId } = useProjects();
  const history = useQuery({
    ...historyQuery(workspaceId, { days }, projectId),
    enabled: Boolean(workspaceId && userId && !compact),
    retry: 1,
  });
  const options = dashboardHomeQueries(workspaceId, userId, projectId);
  const open = useQuery(options.open);
  const acknowledged = useQuery(options.acknowledged);
  const visual = useQuery({ ...options.visual, enabled: options.visual.enabled && !compact });
  const releases = useQuery({ ...options.releases, enabled: options.releases.enabled && !compact });
  const executions = useQueries({ queries: options.active });
  const scope = compact ? [] : releaseScope(releases.data || []);
  const releaseChecks = useQueries({
    queries: scope.map((release) => dashboardReleaseQuery(workspaceId, release.id)),
  });

  const failures = assignedFailures([...(open.data?.items || []), ...(acknowledged.data?.items || [])], userId);
  const reviews = visual.data?.items || [];
  const active = activeRuns(executions.flatMap((query) => query.data || []));
  const releaseItems = scope
    .map((release, index) => ({ release, check: releaseChecks[index] }))
    .filter(({ check }) => !check.data?.readiness.ready || check.isError)
    .sort(
      (left, right) =>
        Number(!left.check.data || left.check.isError) - Number(!right.check.data || right.check.isError),
    );
  const queries = [
    open,
    acknowledged,
    ...executions,
    ...(compact ? [] : [history, visual, releases, ...releaseChecks]),
  ];
  const refreshing = queries.some((query) => query.isFetching);
  const updatedAt = Math.max(0, ...queries.map((query) => query.dataUpdatedAt));
  const canRecord = can(user?.activeWorkspace, "flows:write");
  const canExecute = can(user?.activeWorkspace, "runs:execute");
  const refresh = () => {
    void Promise.allSettled(queries.map((query) => query.refetch()));
  };
  const recent = !compact && history.data?.recent;
  const hasActivity = Boolean(
    failures.length || active.length || (!compact && (history.data?.total || reviews.length || scope.length)),
  );

  if (!workspaceId)
    return (
      <div className="dashboard-home">
        <h1 className="font-display">Dashboard</h1>
        <p role="status" className="db-empty">
          {authLoading
            ? "Loading your workspace…"
            : user
              ? "Select a workspace to see its tests and evidence."
              : "Workspace access is unavailable. Refresh the page to try again."}
        </p>
      </div>
    );

  return (
    <div className="dashboard-home">
      <header className="db-top">
        <h1 className="font-display">Dashboard</h1>
        <div className="db-fresh">
          {updatedAt > 0 && (
            <span>
              Updated{" "}
              <time dateTime={new Date(updatedAt).toISOString()}>
                {new Date(updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </time>
            </span>
          )}
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            aria-label="Refresh dashboard"
            title={refreshing ? "Refreshing…" : "Refresh dashboard"}
            className="db-control"
          >
            <Icon name="refresh" />
          </button>
        </div>
        <div className="db-actions">
          {canExecute ? (
            <Link to="/dashboard/suites" className="db-control">
              <Icon name="run" /> Run a suite
            </Link>
          ) : (
            !compact && (
              <button type="button" disabled className="db-control">
                <Icon name="run" /> Run a suite
              </button>
            )
          )}
          {user?.hosted ? (
            <Link to="/dashboard/flows" className="db-control db-primary">
              <Icon name="run" /> Open tests
            </Link>
          ) : canRecord ? (
            <Link to="/dashboard/cloud-recorder" className="db-control db-primary">
              <Icon name="record" /> Record a test
            </Link>
          ) : (
            !compact && (
              <button type="button" disabled className="db-control db-primary">
                <Icon name="record" /> Record a test
              </button>
            )
          )}
        </div>
      </header>
      {user?.hasPendingInvitation && (
        <aside className="db-invite">
          <h2>You have a pending workspace invitation</h2>
          <p>
            Open the original invitation link while signed in and select <strong>Join</strong>. If you lost the
            link, ask the workspace owner for a new one.
          </p>
        </aside>
      )}
      {!canRecord && !canExecute && (
        <p className="db-access">Ask your workspace owner for access to record or run tests.</p>
      )}
      {user?.hosted ? <HostedUsage /> : <section className="db-guide" aria-label="First test guide">
        <OnboardingChecklist key={workspaceId} hasActivity={hasActivity} />
      </section>}
      {!compact && <RunActivity days={days} setDays={setDays} data={history.data} isError={history.isError} />}

      <div className="db-main" data-split={Boolean(recent && recent.length)}>
        {recent && recent.length > 0 && <RecentRuns recent={recent} days={days} />}
        <div className="db-work">
          <header className="db-line">
            <h2>Your work queue</h2>
          </header>
          <div className="db-groups">
            <Queue
              kind="failures"
              title="Assigned failures"
              count={failures.length}
              state={queueState([open, acknowledged])}
              more={Boolean(open.data?.nextCursor || acknowledged.data?.nextCursor)}
              empty="None assigned"
              link={
                <Link to="/dashboard/quality" search={{ tab: "incidents" }} aria-label="Open failure inbox">
                  <Icon name="next" />
                </Link>
              }
            >
              {failures.slice(0, QUEUE_ROW_LIMIT).map((failure) => (
                <li key={failure.id}>
                  <div className="db-line">
                    <Link to="/dashboard/quality" search={{ tab: "incidents", cluster: failure.id }}>
                      {failure.title}
                    </Link>
                    <span className="db-priority" data-priority={failure.priority}>
                      {titleCase(failure.priority)}
                    </span>
                  </div>
                  <p>
                    {failure.occurrences} occurrence{failure.occurrences === 1 ? "" : "s"} ·{" "}
                    {relativeTime(failure.lastSeenAt)}
                  </p>
                </li>
              ))}
            </Queue>
            <Queue
              kind="active"
              title="Active runs"
              count={active.length}
              state={queueState(executions)}
              more={executions.some((query) => query.data?.length === QUEUE_ROW_LIMIT)}
              empty="None running"
              link={
                <Link to="/dashboard/runs" aria-label="Open all runs">
                  <Icon name="next" />
                </Link>
              }
            >
              {active.slice(0, QUEUE_ROW_LIMIT).map((run) => (
                <li key={run.id}>
                  <div className="db-line">
                    <Link to="/dashboard/runs/$id" params={{ id: run.id }}>
                      {run.flow?.name || "Flow unavailable"}
                    </Link>
                    <span className="db-priority">{titleCase(run.status)}</span>
                  </div>
                  <p>
                    {run.environment} · {run.browser} · Created {relativeTime(run.createdAt).toLowerCase()}
                  </p>
                </li>
              ))}
            </Queue>
            {!compact && (
              <>
                <Queue
                  kind="reviews"
                  title="Visual reviews"
                  count={reviews.length}
                  state={queueState([visual])}
                  more={Boolean(visual.data?.nextCursor)}
                  empty="Up to date"
                  link={
                    <Link to="/dashboard/quality" search={{ tab: "reviews" }} aria-label="Open visual review">
                      <Icon name="next" />
                    </Link>
                  }
                >
                  {reviews.slice(0, QUEUE_ROW_LIMIT).map((review) => (
                    <li key={review.id}>
                      <Link to="/dashboard/runs/$id" params={{ id: review.id }}>
                        {review.flow.name}
                      </Link>
                      <p>
                        <span className="db-priority">
                          {review.stepResults.length ? "Review needed" : "Evidence pending"}
                        </span>
                        {review.stepResults.length > 0 &&
                          " · " +
                            review.stepResults.length +
                            " change" +
                            (review.stepResults.length === 1 ? "" : "s")}{" "}
                        · {review.environment} · {review.browser}
                      </p>
                    </li>
                  ))}
                </Queue>
                <Queue
                  kind="releases"
                  title="Release blockers"
                  count={releaseItems.length}
                  state={queueState([releases, ...releaseChecks])}
                  empty={scope.length ? "None in " + scope.length + " checked" : "No upcoming releases"}
                  link={
                    <Link to="/dashboard/releases" aria-label="Open Releases">
                      <Icon name="next" />
                    </Link>
                  }
                >
                  {releaseItems.map(({ release, check }) => (
                    <li key={release.id}>
                      <div className="db-line">
                        <Link to="/dashboard/releases/$id" params={{ id: release.id }}>
                          {release.name}
                        </Link>
                        <span>{targetDate(release.targetDate)}</span>
                      </div>
                      <p>
                        {check.isError
                          ? "Readiness is unavailable. Open the release to retry."
                          : check.data
                            ? readinessReasons(check.data.readiness).join(" · ")
                            : "Checking current acceptance evidence…"}
                      </p>
                    </li>
                  ))}
                </Queue>
                {(releases.data?.filter((r) => r.status === "active" || r.status === "draft").length ?? 0) >
                  RELEASE_CHECK_LIMIT && (
                  <p className="db-more">
                    Readiness covers the next {RELEASE_CHECK_LIMIT} active or draft releases.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
