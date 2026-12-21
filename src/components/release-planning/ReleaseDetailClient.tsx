import { ItemProject } from "@/components/Projects";
import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { planningQuery, type ReleaseDetail, type ReleaseSummary, type PlanSummary } from "@/lib/release-api";
import Icon from "../navbar/Icon";
import { Glyph } from "../run-history/presentation";
import { ErrorMessage, usePlanningAction } from "./PlanningUI";
import { CaseResults, RequirementProgress } from "./ReleaseOverview";
import { StateLabel, TargetDate, Verdict } from "./releaseUi";
import ReleaseSecurity from "./ReleaseSecurity";
import "./releases.css";

function PlanList({ plans }: { plans: PlanSummary[] }) {
  return plans.length ? (
    <ul className="rl-detail-list">
      {plans.map((plan) => (
        <li key={plan.id}>
          <Link to="/dashboard/test-plans/$id" params={{ id: plan.id }}>
            <div>
              <strong>{plan.name}</strong>
              <p>
                {plan.suiteId ? "Suite linked" : "Manual only"}
                {plan.readiness &&
                  (plan.readiness.total
                    ? ` · ${plan.readiness.passed}/${plan.readiness.total} passed`
                    : " · No cases selected")}
              </p>
            </div>
            <StateLabel status={plan.status} />
            <Icon name="next" />
          </Link>
        </li>
      ))}
    </ul>
  ) : (
    <p className="rl-message">No test plans yet.</p>
  );
}

function RequirementList({ release }: { release: ReleaseDetail }) {
  return (
    <section id="requirements" className="rl-card">
      <div className="rl-card-head">
        <h2>Requirements</h2>
        <Link className="rl-link" to="/dashboard/requirements">
          Manage <Glyph name="right" />
        </Link>
      </div>
      <RequirementProgress release={release} />
      {!!release.requirements.length && (
        <ul className="rl-detail-list">
          {release.requirements.map(({ id, key, title, coverage }) => (
            <li className="rl-requirement" key={id}>
              <div>
                <span>{key}</span>
                <strong>{title}</strong>
                <p>{coverage.total ? `${coverage.passed} of ${coverage.total} passed` : "No cases linked"}</p>
              </div>
              <StateLabel status={coverage.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AddPlan({ id }: { id: string }) {
  const navigate = useNavigate();
  const action = usePlanningAction();
  const suites = useQuery(planningQuery<{ id: string; name: string }[]>("/api/suites"));
  const [name, setName] = useState("");
  const [suiteId, setSuiteId] = useState("");
  return (
    <form
      className="rl-add-plan"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim() || action.isPending) return;
        action.mutate(
          { path: "/api/test-plans", body: { name: name.trim(), releaseId: id, suiteId: suiteId || null } },
          {
            onSuccess: (plan) => void navigate({ to: "/dashboard/test-plans/$id", params: { id: plan.id } }),
          },
        );
      }}
    >
      <label>
        New plan name
        <input
          required
          maxLength={180}
          className="rl-field"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Acceptance cycle"
        />
      </label>
      <label>
        Automation suite
        <select
          aria-label="Automation suite"
          disabled={suites.isLoading}
          className="rl-field"
          value={suiteId}
          onChange={(event) => setSuiteId(event.target.value)}
        >
          <option value="">Manual execution only</option>
          {suites.data?.map((suite) => (
            <option value={suite.id} key={suite.id}>
              {suite.name}
            </option>
          ))}
        </select>
      </label>
      {suites.error && (
        <p role="alert">
          Couldn’t load suites.{" "}
          <button type="button" className="rl-link" onClick={() => void suites.refetch()}>
            Retry
          </button>
        </p>
      )}
      <ErrorMessage error={action.error} />
      <button type="submit" className="rl-button" disabled={!name.trim() || action.isPending}>
        <Icon name="plus" />
        {action.isPending ? "Adding…" : "Add test plan"}
      </button>
    </form>
  );
}

export default function ReleaseDetailClient({ id }: { id: string }) {
  const path = "/api/releases/" + encodeURIComponent(id);
  const query = useQuery({ ...planningQuery<ReleaseDetail>(path), refetchInterval: 5000 });
  const { user } = useAuth();
  const action = usePlanningAction();
  const [editing, setEditing] = useState(false);
  const [editingSecurity, setEditingSecurity] = useState(false);
  const release = query.data;
  if (!release)
    return query.error ? <ErrorMessage error={query.error} /> : <p role="status">Loading release evidence…</p>;
  const canWrite = can(user?.activeWorkspace, "planning:write");
  const canApprove = canWrite && can(user?.activeWorkspace, "quality:manage");
  const locked = ["released", "archived"].includes(release.status);
  const editable = canWrite && !locked;
  const canArchive = editable || (canApprove && release.status === "released");
  const changeStatus = (status: string) => action.mutate({
    path, method: "PATCH", body: { status, expectedUpdatedAt: release.updatedAt },
  });

  return (
    <div className="release-workspace rl-details">
      <div className="rl-detail-meta">
        <Link to="/dashboard/releases" className="rl-link">
          ← All releases
        </Link>
        <StateLabel status={release.status} />
        <span className="rl-target">
          <Glyph name="calendar" />
          {release.targetDate && "Target "}
          <TargetDate value={release.targetDate} />
        </span>
      </div>
      <header className="rl-header">
        <h1 className="font-display">{release.name}</h1>
        <ItemProject kind="releaseIds" item={release} />
        {(editable || canApprove) && !editing && (
          <div className="rl-actions">
            {editable && (
              <button
                className="rl-button"
                disabled={action.isPending}
                type="button"
                onClick={() => setEditing(true)}
              >
                Edit release
              </button>
            )}
            {canArchive && (
              <button
                className="rl-button"
                type="button"
                disabled={action.isPending}
                onClick={() => changeStatus("archived")}
              >
                Archive release
              </button>
            )}
            {canApprove &&
              (locked ? (
                <button
                  className="rl-button rl-primary"
                  type="button"
                  disabled={action.isPending}
                  onClick={() => changeStatus("active")}
                >
                  Reopen release
                </button>
              ) : (
                <button
                  className="rl-button rl-primary"
                  type="button"
                  disabled={!release.readiness.ready || editingSecurity || action.isPending || !!query.error}
                  onClick={() => changeStatus("released")}
                >
                  Approve release
                </button>
              ))}
          </div>
        )}
      </header>
      {editing && editable ? (
        <ReleaseEditor release={release} onClose={() => setEditing(false)} />
      ) : (
        release.description && <p className="rl-description">{release.description}</p>
      )}
      <ErrorMessage error={query.error || action.error} />
      <div className="rl-detail-grid">
        <div>
          <section className="rl-card">
            <div className="rl-card-head">
              <h2>Release readiness</h2>
              {locked ? (
                <StateLabel status={release.status} />
              ) : (
                !query.error && <Verdict ready={release.readiness.ready} />
              )}
            </div>
            <div className="rl-summary">
              <CaseResults data={release.readiness} />
            </div>
            {!locked && (
              <p className="rl-rule">
                Approval requires passing evidence for every selected case and active requirement.
              </p>
            )}
          </section>
          <section className="rl-card">
            <div className="rl-card-head">
              <h2>Test plans</h2>
            </div>
            <PlanList plans={release.plans} />
            {editable && <AddPlan id={id} />}
          </section>
        </div>
        <div>
          <ReleaseSecurity key={release.id} release={release} workspaceId={user?.activeWorkspace?.id ?? ""}
            canManage={canApprove && !locked && !action.isPending && !query.error}
            editing={editingSecurity} setEditing={setEditingSecurity} />
          <RequirementList release={release} />
        </div>
      </div>
    </div>
  );
}

function ReleaseEditor({ release, onClose }: { release: ReleaseSummary; onClose: () => void }) {
  const [name, setName] = useState(release.name);
  const [description, setDescription] = useState(release.description || "");
  const [date, setDate] = useState(release.targetDate?.slice(0, 10) || "");
  const action = usePlanningAction();
  return (
    <div className="rl-card rl-editor">
      <form
        className="rl-edit-fields"
        onSubmit={(event) => {
          event.preventDefault();
          action.mutate(
            {
              path: `/api/releases/${release.id}`,
              method: "PATCH",
              body: {
                name,
                description: description || null,
                targetDate: date ? `${date}T12:00:00.000Z` : null,
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <label className="grid gap-2 text-xs text-slate-400">
          Release name
          <input
            required
            className="rl-field"
            maxLength={180}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="grid gap-2 text-xs text-slate-400">
          Target date
          <input
            type="date"
            className="rl-field"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        <label className="grid gap-2 text-xs text-slate-400 md:col-span-2">
          Description
          <textarea
            className="rl-field"
            rows={3}
            maxLength={8000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <div className="rl-actions">
          <button className="rl-button rl-primary" disabled={!name.trim() || action.isPending}>
            Save release
          </button>
          <button type="button" className="rl-button" onClick={onClose} disabled={action.isPending}>
            Cancel
          </button>
        </div>
        <ErrorMessage error={action.error} />
      </form>
    </div>
  );
}
