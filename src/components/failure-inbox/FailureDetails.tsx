import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { runsQueryOptions } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";
import FailureDefects from "../FailureDefects";
import Icon from "../navbar/Icon";
import { Glyph, StatusIcon, titleCase } from "../run-history/presentation";
import {
  categoryName,
  dateTime,
  FailureStatus,
  Mark,
  Owner,
  priorities,
  Priority,
  type Cluster,
  type Member,
} from "./presentation";

type Comparison = {
  left: { id: string };
  right: { id: string };
  summary: { changedSteps: number; durationDelta: number };
  steps: Array<{
    stepId: string;
    action: string;
    statusChanged: boolean;
    left: { status: string } | null;
    right: { status: string } | null;
  }>;
};

function sameOrigin(left: string, right?: string) {
  try {
    return new URL(left).origin === new URL(right ?? "").origin;
  } catch {
    return left === right;
  }
}

export type Draft = Pick<Cluster, "assigneeId" | "priority" | "issueUrl" | "notes">;
type Props = { cluster: Cluster; members: Member[]; draft?: Draft; onDraft: (draft?: Draft) => void };

function TriageForm({
  members,
  draft,
  onDraft,
  pending,
  save,
}: Omit<Props, "cluster" | "draft"> & { draft: Draft; pending: boolean; save: (fields: Draft) => void }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save({ ...draft, issueUrl: draft.issueUrl?.trim() || null });
      }}
    >
      <fieldset className="fi-editor" disabled={pending}>
        <div className="fi-fields">
          <label>
            Owner
            <select
              className="fi-field"
              aria-label="Owner"
              value={draft.assigneeId ?? ""}
              onChange={(e) => onDraft({ ...draft, assigneeId: e.target.value || null })}
            >
              <option value="">Unassigned</option>
              {draft.assigneeId && !members.some((m) => m.id === draft.assigneeId) && (
                <option value={draft.assigneeId}>Unknown member</option>
              )}
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name || member.email}
                </option>
              ))}
            </select>
          </label>
          <label>
            Priority
            <select
              className="fi-field"
              value={draft.priority}
              onChange={(e) => onDraft({ ...draft, priority: e.target.value as Cluster["priority"] })}
            >
              {priorities.map((value) => (
                <option key={value} value={value}>
                  {titleCase(value)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Linked issue URL
          <input
            type="url"
            className="fi-field"
            value={draft.issueUrl ?? ""}
            placeholder="https://your-tracker.example/issues/123"
            maxLength={2000}
            onChange={(e) => onDraft({ ...draft, issueUrl: e.target.value })}
          />
        </label>
        <label>
          Investigation notes
          <textarea
            className="fi-field"
            value={draft.notes}
            rows={3}
            maxLength={8000}
            onChange={(e) => onDraft({ ...draft, notes: e.target.value })}
          />
        </label>
        <div className="fi-actions">
          <button type="submit" className="fi-button fi-primary">
            {pending ? "Saving…" : "Save triage"}
          </button>
          <button type="button" className="fi-button" onClick={() => onDraft()}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function Verification({
  cluster,
  canReview,
  pending,
  resolve,
  error,
}: {
  cluster: Cluster;
  canReview: boolean;
  pending: boolean;
  resolve: (id: string) => void;
  error?: string;
}) {
  const latest = cluster.runs[0];
  const [resolutionRunId, setResolutionRunId] = useState("");
  const candidates = useQuery({
    ...runsQueryOptions({ flowId: latest?.flow.id, status: "passed", limit: 50 }),
    enabled: canReview && !!latest && cluster.status !== "resolved",
  });
  if (cluster.status === "resolved")
    return (
      <section className="fi-section">
        <h3>Verification</h3>
        <div className="fi-actions">
          {cluster.resolutionRunId && (
            <Link className="fi-evidence" to="/dashboard/runs/$id" params={{ id: cluster.resolutionRunId }}>
              <Mark name="resolved" />
              Resolution evidence
              <Glyph name="right" />
            </Link>
          )}
          {cluster.resolutionEvidence?.length > 1 &&
            cluster.resolutionEvidence.map((item) => (
              <Link
                key={item.runId}
                className="fi-evidence"
                to="/dashboard/runs/$id"
                params={{ id: item.runId }}
              >
                Verified {item.environment} / {item.browser} <Glyph name="right" />
              </Link>
            ))}
          {cluster.resolvedAt && <span>Resolved {dateTime(cluster.resolvedAt)}</span>}
        </div>
      </section>
    );
  if (!canReview || !latest) return null;
  const verificationRuns =
    candidates.data?.filter(
      (run) =>
        run.environment === latest.environment &&
        run.browser === latest.browser &&
        run.deviceProfileKey === latest.deviceProfileKey &&
        run.environmentId === latest.environmentId &&
        sameOrigin(run.targetUrl, latest.targetUrl) &&
        new Date(run.createdAt) >= new Date(cluster.lastSeenAt),
    ) ?? [];
  const valid = verificationRuns.some((run) => run.id === resolutionRunId);
  return (
    <section className="fi-section">
      <h3>Verify the fix</h3>
      <p>Each affected browser, device and environment needs a passing run after the latest failure.</p>
      <div className="fi-verify">
        <select
          className="fi-field"
          aria-label="Passing verification run"
          disabled={!verificationRuns.length || pending}
          value={valid ? resolutionRunId : ""}
          onChange={(e) => setResolutionRunId(e.target.value)}
        >
          <option value="">
            {candidates.isLoading
              ? "Checking for passing runs…"
              : verificationRuns.length
                ? "Choose a passing verification run"
                : "No matching passing runs"}
          </option>
          {verificationRuns.map((run) => (
            <option key={run.id} value={run.id}>
              {dateTime(run.createdAt)} · {run.id.slice(-8)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="fi-button fi-resolve"
          disabled={!valid || pending}
          onClick={() => resolve(resolutionRunId)}
        >
          <Mark name="resolved" />
          Resolve with evidence
        </button>
      </div>
      {candidates.error && <p role="alert">{candidates.error.message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

const transitions = [
  ["open", "Reopen"],
  ["acknowledged", "Acknowledge"],
  ["ignored", "Ignore"],
] as const;
export default function FailureDetails({ cluster, members, draft, onDraft }: Props) {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const canReview = can(workspace, "runs:review");
  const canRun = can(workspace, "runs:execute");
  const navigate = useNavigate();
  const client = useQueryClient();
  const { id, assigneeId, priority, issueUrl, notes, runs } = cluster;
  const latest = runs[0];
  const endpoint = `/api/quality/clusters/${id}`;
  const update = useMutation({
    mutationFn: (fields: Draft | { status: string; resolutionRunId?: string }) =>
      fetchJson(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      }),
    onSuccess: async (_, fields) => {
      await client.invalidateQueries({ queryKey: ["quality"] });
      if (!("status" in fields)) onDraft();
    },
  });
  const rerun = useMutation({
    mutationFn: () => fetchJson<{ id: string }>(endpoint + "/rerun", { method: "POST" }),
    onSuccess: ({ id }) => {
      void client.invalidateQueries({ queryKey: ["runs"] });
      void navigate({ to: "/dashboard/runs/$id", params: { id } });
    },
  });
  const compare = useMutation({
    mutationFn: () => fetchJson<Comparison>(`/api/quality/compare/last-passing/${latest.id}`),
  });
  const comparison = compare.data?.right.id === latest?.id ? compare.data : undefined;
  const copy = useMutation({
    mutationFn: () => {
      const url = new URL("/dashboard/quality", window.location.origin);
      url.searchParams.set("tab", "incidents");
      url.searchParams.set("cluster", id);
      return navigator.clipboard.writeText(url.href);
    },
  });
  const pending = update.isPending || rerun.isPending;
  const resolving = update.variables && "status" in update.variables && update.variables.status === "resolved";
  return (
    <article className="fi-article">
      <div className="fi-overview">
        <div className="fi-context">
          <FailureStatus cluster={cluster} />
          <Priority value={priority} />
          <span>{categoryName(cluster.category)}</span>
          <button
            type="button"
            className="fi-copy"
            title="Copy link to failure"
            aria-label="Copy link to failure"
            onClick={() => copy.mutate()}
          >
            {copy.isSuccess ? (
              <>
                <span role="status" className="sr-only">
                  Link copied
                </span>
                <Glyph name="check" />
              </>
            ) : (
              <Mark name="link" />
            )}
          </button>
        </div>
        {copy.error && <p role="alert">Couldn’t copy the link. Check clipboard permissions and try again.</p>}
        <h2 className="font-display">{cluster.title}</h2>
        {canReview && draft ? (
          <TriageForm
            members={members}
            draft={draft}
            onDraft={onDraft}
            pending={pending}
            save={(fields) => update.mutate(fields)}
          />
        ) : (
          <>
            <dl className="fi-facts">
              <div>
                <dt>Owner</dt>
                <dd>
                  <Owner id={assigneeId} members={members} />
                </dd>
              </div>
              <div>
                <dt>First seen</dt>
                <dd title={new Date(cluster.firstSeenAt).toLocaleString()}>{dateTime(cluster.firstSeenAt)}</dd>
              </div>
              <div>
                <dt>Last seen</dt>
                <dd title={new Date(cluster.lastSeenAt).toLocaleString()}>{dateTime(cluster.lastSeenAt)}</dd>
              </div>
              <div>
                <dt>Occurrences</dt>
                <dd>{cluster.occurrences}</dd>
              </div>
            </dl>
            {notes && (
              <div className="fi-notes">
                <h3>Investigation notes</h3>
                <p>{notes}</p>
              </div>
            )}
            <div className="fi-actions">
              {canReview ? (
                <>
                  <button
                    type="button"
                    className="fi-button fi-primary"
                    disabled={pending}
                    onClick={() => {
                      update.reset();
                      onDraft({ assigneeId, priority, issueUrl, notes });
                    }}
                  >
                    <Mark name="edit" size={15} />
                    Triage failure
                  </button>
                  {transitions
                    .filter(([status]) => cluster.status !== status)
                    .map(([status, label]) => (
                      <button
                        type="button"
                        className="fi-button"
                        key={status}
                        disabled={pending}
                        onClick={() => update.mutate({ status })}
                      >
                        <Mark name={status} size={15} />
                        {label}
                      </button>
                    ))}
                </>
              ) : (
                <p>Updating triage requires permission to review runs.</p>
              )}
              {issueUrl && (
                <a className="fi-issue" href={issueUrl} target="_blank" rel="noreferrer">
                  Linked issue <Icon name="external" />
                </a>
              )}
            </div>
          </>
        )}
        {update.error && !resolving && <p role="alert">{update.error.message}</p>}
        {update.isSuccess && (
          <p role="status">{"status" in update.variables ? "Status updated." : "Triage saved."}</p>
        )}
      </div>
      <section className="fi-section fi-affected">
        <h3>Affected runs</h3>
        {latest ? (
          <>
            <div className="fi-runs">
              {runs.map((run) => (
                <Link
                  key={run.id}
                  to="/dashboard/runs/$id"
                  params={{ id: run.id }}
                  title={new Date(run.createdAt).toLocaleString()}
                >
                  <span className="fi-run-state" title={titleCase(run.status)}>
                    <StatusIcon status={run.status} />
                  </span>
                  <strong>{run.flow.name}</strong>
                  <span>
                    {runs.length > 1 && dateTime(run.createdAt) + " · "}
                    {run.environment} · {titleCase(run.browser)}
                    {run.deviceProfileKey && run.deviceProfileKey !== "desktop"
                      ? " · " + titleCase(run.deviceProfileKey)
                      : ""}
                  </span>
                  <Icon name="next" />
                </Link>
              ))}
            </div>
            <div className="fi-actions">
              <button
                type="button"
                className="fi-button"
                disabled={!canRun || pending}
                onClick={() => rerun.mutate()}
              >
                <Icon name="run" />
                {rerun.isPending ? "Starting run…" : "Rerun affected flow"}
              </button>
              <button
                type="button"
                className="fi-button"
                disabled={compare.isPending}
                onClick={() => compare.mutate()}
              >
                <Mark name="compare" />
                {compare.isPending ? "Comparing…" : "Compare to last passing"}
              </button>
            </div>
            {comparison && (
              <div className="fi-comparison">
                <p>
                  {comparison.summary.changedSteps} changed{" "}
                  {comparison.summary.changedSteps === 1 ? "step" : "steps"} ·{" "}
                  {comparison.summary.durationDelta > 0 ? "+" : ""}
                  {comparison.summary.durationDelta} ms
                </p>
                <ul>
                  {comparison.steps
                    .filter((step) => step.statusChanged)
                    .map((step) => (
                      <li key={step.stepId}>
                        {step.action} · {step.left?.status ?? "missing"} → {step.right?.status ?? "missing"}
                      </li>
                    ))}
                </ul>
                <Link to="/dashboard/runs/$id" params={{ id: comparison.left.id }}>
                  View passing baseline →
                </Link>
              </div>
            )}
            {(compare.error || rerun.error) && <p role="alert">{(compare.error || rerun.error)?.message}</p>}
          </>
        ) : (
          <p>No affected runs are available.</p>
        )}
      </section>
      <Verification
        cluster={cluster}
        canReview={canReview}
        pending={pending}
        error={resolving ? update.error?.message : undefined}
        resolve={(resolutionRunId) => update.mutate({ status: "resolved", resolutionRunId })}
      />
      <FailureDefects
        clusterId={id}
        active={["open", "acknowledged"].includes(cluster.status)}
        canManage={can(workspace, "defects:manage")}
      />
    </article>
  );
}
