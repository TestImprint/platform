import { useProjects, useDraftProject, useProjectSelection, ItemProject, ProjectSelect } from "@/components/Projects";
import { Glyph } from "../run-history/presentation";
import { can } from "@/lib/permissions";
import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { inProject } from "@/lib/projects";
import { planningQuery, type CaseChoice, type ReleaseSummary, type Requirement } from "@/lib/release-api";
import {
  Badge,
  CasePicker,
  ErrorMessage,
  inputStyle,
  Panel,
  primaryStyle,
  secondaryStyle,
  usePlanningAction,
} from "./PlanningUI";

export default function RequirementsClient() {
  const { projectId } = useProjects();
  const [creationProject, setCreationProject] = useDraftProject();
  const [releaseId, setReleaseId] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const requirements = useQuery(
    planningQuery<Requirement[]>(
      inProject(`/api/requirements${releaseId ? `?releaseId=${encodeURIComponent(releaseId)}` : ""}`, projectId),
    ),
  );
  const releases = useQuery(planningQuery<ReleaseSummary[]>("/api/releases"));
  const cases = useQuery(planningQuery<CaseChoice[]>("/api/test-cases"));
  const { user } = useAuth();
  const canWrite = can(user?.activeWorkspace, "planning:write");
  const [key, setKey] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [newReleaseId, setNewReleaseId] = useState("");
  const action = usePlanningAction();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("All");
  const items = requirements.data || [];
  const groups = [
    ["All", items],
    ["Verified", items.filter((item) => item.coverage.status === "passed")],
    ["Changed definitions", items.filter((item) => item.coverage.status === "stale")],
    ["Needs review", items.filter((item) => !["passed", "stale"].includes(item.coverage.status))],
  ] as const;
  const filtered = (groups.find(([label]) => label === status)?.[1] ?? items).filter((item) =>
    (item.key + " " + item.title).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const selection = useProjectSelection("requirementIds", filtered);
  return (
    <div className="release-workspace pd-workspace">
      <header className="rl-header">
        <h1 className="font-display">Requirements coverage</h1>
        {canWrite && (
          <button className="rl-link pd-jump" type="button" onClick={() => keyInput.current?.focus()}>
            Add a requirement
          </button>
        )}
        <Link className="rl-link" to="/dashboard/releases">
          View releases <Glyph name="right" />
        </Link>
      </header>
      <ErrorMessage error={requirements.error || releases.error || cases.error || action.error} />
      <div role="group" aria-label="Coverage status" className="pd-summary pd-groups">
        {groups.map(([label, group]) => (
          <button key={label} type="button" aria-pressed={status === label} onClick={() => setStatus(label)}>
            <span>{label}</span>
            <strong>{requirements.data ? group.length : "—"}</strong>
          </button>
        ))}
      </div>
      <div className="pd-coverage" data-write={canWrite}>
        {canWrite && (
          <Panel className="pd-create">
            <h2>Add a requirement</h2>
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                action.mutate(
                  {
                    path: "/api/requirements",
                    body: { key, title, projectId: creationProject, description: description || null, releaseId: newReleaseId || null },
                  },
                  {
                    onSuccess: () => {
                      setKey("");
                      setTitle("");
                      setDescription("");
                      setStatus("All");
                      setSearch("");
                      if (releaseId && releaseId !== newReleaseId) setReleaseId("");
                    },
                  },
                );
              }}
            >
              <label className="grid gap-2 text-xs text-slate-400">
                Requirement key
                <input
                  ref={keyInput}
                  required
                  maxLength={64}
                  pattern="[A-Za-z0-9](?:[A-Za-z0-9_.]|-)*"
                  className={inputStyle}
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  placeholder="CHECKOUT-01"
                />
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Requirement title
                <input
                  required
                  maxLength={180}
                  className={inputStyle}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Customers can complete a card payment"
                />
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Project
                <ProjectSelect value={creationProject} onChange={setCreationProject} />
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Release scope
                <select
                  aria-label="Release scope"
                  className={inputStyle}
                  value={newReleaseId}
                  onChange={(event) => setNewReleaseId(event.target.value)}
                >
                  <option value="">Across test plans</option>
                  {releases.data
                    ?.filter((item) => !["released", "archived"].includes(item.status))
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Acceptance description
                <textarea
                  className={inputStyle}
                  rows={2}
                  maxLength={8000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </label>
              <button
                className={`${primaryStyle} justify-self-start`}
                disabled={!key.trim() || !title.trim() || action.isPending}
              >
                Create requirement
              </button>
            </form>
          </Panel>
        )}
        <div className="pd-panel pd-matrix">
          <div className="pd-tools">
            <h2>Coverage matrix</h2>
            <label className="rl-search">
              <Glyph name="search" />
              <input
                type="search"
                aria-label="Search requirements"
                placeholder="Search key or title"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="pd-release" title="Filter by release">
              <select
                aria-label="Filter by release"
                className={inputStyle}
                value={releaseId}
                onChange={(event) => setReleaseId(event.target.value)}
              >
                <option value="">All releases</option>
                {releases.data?.map((release) => (
                  <option key={release.id} value={release.id}>
                    {release.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {requirements.isLoading && (
            <p role="status" className="py-10 text-center text-sm text-slate-400">
              Reading requirement evidence…
            </p>
          )}
          {requirements.data?.length === 0 && (
            <Panel className="p-12 text-center text-sm text-slate-500">
              No requirements match this release. Add one and link the cases that verify it.
            </Panel>
          )}
          {!!items.length && filtered.length === 0 && (
            <p className="p-6 text-center text-sm text-slate-400">No requirements match these filters.</p>
          )}
          {selection.controls}
          {filtered.map((requirement) => (
            <RequirementCard check={selection.check(requirement.id, requirement.title)}
              key={`${requirement.id}:${requirement.title}:${requirement.status}:${requirement.releaseId}`}
              requirement={requirement}
              cases={cases.data || []}
              releases={releases.data || []}
              canWrite={canWrite}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function RequirementCard({
  check,
  requirement,
  cases,
  releases,
  canWrite,
}: {
  check: React.ReactNode;
  requirement: Requirement;
  cases: CaseChoice[];
  releases: ReleaseSummary[];
  canWrite: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [key, setKey] = useState(requirement.key);
  const [title, setTitle] = useState(requirement.title);
  const [description, setDescription] = useState(requirement.description || "");
  const [releaseId, setReleaseId] = useState(requirement.releaseId || "");
  const action = usePlanningAction();
  const release = releases.find((item) => item.id === requirement.releaseId);
  const editable = canWrite && !["released", "archived"].includes(release?.status || "");
  return (
    <Panel className="pd-requirement">
      <div className="pd-requirement-head">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            {check}<ItemProject item={requirement} kind="requirementIds" />
            <span className="text-xs font-semibold text-cyan-300">{requirement.key}</span>
            <Badge status={requirement.coverage.status} />
            {requirement.status !== "active" && <Badge status={requirement.status} />}
          </div>
          <h3 className="mt-1.5 break-words text-sm font-semibold text-white">{requirement.title}</h3>

          <p className="mt-1 text-xs text-slate-400">
            {requirement.coverage.passed}/{requirement.coverage.total} reviewed cases passed ·{" "}
            {release?.name || "Across test plans"}
          </p>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className={secondaryStyle}
        >
          {expanded ? "Close coverage" : "Inspect coverage"}
        </button>
      </div>
      {expanded && (
        <div className="space-y-5 border-t border-white/5 bg-black/10 p-6">
          {requirement.description && (
            <p className="whitespace-pre-wrap text-sm leading-6 text-slate-400">{requirement.description}</p>
          )}
          <ErrorMessage error={action.error} />
          <div className="divide-y divide-white/5 rounded-xl border border-white/10">
            {requirement.cases.map((link) => (
              <div key={link.id} className="flex flex-wrap items-start gap-4 p-4">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-200">{link.definition.title}</p>
                  <p className="mt-1 font-mono text-[10px] text-slate-600">
                    Reviewed definition {link.definitionHash.slice(0, 10)}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {link.testCaseId && (
                      <Link
                        to="/dashboard/test-cases/$id"
                        params={{ id: link.testCaseId }}
                        className="text-xs text-cyan-300"
                      >
                        Source case →
                      </Link>
                    )}
                    {link.planEvidence && (
                      <Link
                        to="/dashboard/test-plans/$id"
                        params={{ id: link.planEvidence.planId }}
                        className="text-xs text-cyan-300"
                      >
                        Execution evidence →
                      </Link>
                    )}
                  </div>
                  {link.planEvidence?.runEvidence?.length ? (
                    <div className="mt-3 space-y-2">
                      {link.planEvidence.runEvidence.map((run) => (
                        <div key={run.id} className="rounded-lg border border-white/10 p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to="/dashboard/runs/$id"
                              params={{ id: run.effectiveRunId || run.id }}
                              className="break-words text-xs text-cyan-300"
                            >
                              {run.environment} / {run.browser} ·{" "}
                              {run.deviceProfileKey === "desktop" ? "Desktop" : "Device profile"} →
                            </Link>
                            <Badge status={run.status} />
                          </div>
                          {run.defects.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-3">
                              {run.defects.map((defect) => (
                                <a
                                  key={defect.id}
                                  href={defect.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="break-all text-xs text-amber-200"
                                >
                                  {defect.key || `${defect.provider} issue`} ·{" "}
                                  {defect.remoteStatus || defect.state || "Pending sync"} ↗
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                <Badge status={link.status} />
                {editable && (
                  <div className="flex gap-3">
                    {link.status === "stale" && link.testCaseId && (
                      <button
                        type="button"
                        disabled={action.isPending}
                        onClick={() =>
                          action.mutate({ path: `/api/requirements/${requirement.id}/cases/${link.id}/refresh` })
                        }
                        className="text-xs text-amber-200"
                      >
                        Review latest definition
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate({
                          path: `/api/requirements/${requirement.id}/cases/${link.id}`,
                          method: "DELETE",
                        })
                      }
                      className="text-xs text-rose-300"
                    >
                      Unlink
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!requirement.cases.length && (
              <p className="p-6 text-sm text-slate-500">
                This requirement has no coverage. Link at least one test case.
              </p>
            )}
          </div>
          {editable && (
            <>
              <CasePicker
                cases={cases}
                selected={selected}
                onChange={setSelected}
                excluded={requirement.cases.flatMap((item) => (item.testCaseId ? [item.testCaseId] : []))}
              />
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className={primaryStyle}
                  disabled={!selected.length || action.isPending}
                  onClick={() =>
                    action.mutate(
                      { path: `/api/requirements/${requirement.id}/cases`, body: { testCaseIds: selected } },
                      { onSuccess: () => setSelected([]) },
                    )
                  }
                >
                  Link reviewed test cases
                </button>
                <button type="button" onClick={() => setEditing((value) => !value)} className={secondaryStyle}>
                  {editing ? "Hide editing" : "Edit requirement"}
                </button>
                <button
                  type="button"
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate({
                      path: `/api/requirements/${requirement.id}`,
                      method: "PATCH",
                      body: { status: requirement.status === "archived" ? "active" : "archived" },
                    })
                  }
                  className={secondaryStyle}
                >
                  {requirement.status === "archived" ? "Restore requirement" : "Archive requirement"}
                </button>
              </div>
            </>
          )}
          {editing && editable && (
            <form
              className="grid gap-4 border-t border-white/10 pt-5 md:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                action.mutate(
                  {
                    path: `/api/requirements/${requirement.id}`,
                    method: "PATCH",
                    body: { key, title, description: description || null, releaseId: releaseId || null },
                  },
                  { onSuccess: () => setEditing(false) },
                );
              }}
            >
              <label className="grid gap-2 text-xs text-slate-400">
                Requirement key
                <input
                  required
                  maxLength={64}
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  className={inputStyle}
                />
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Title
                <input
                  required
                  maxLength={180}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className={inputStyle}
                />
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Release
                <select
                  aria-label="Release"
                  value={releaseId}
                  onChange={(event) => setReleaseId(event.target.value)}
                  className={inputStyle}
                >
                  <option value="">Across test plans</option>
                  {releases
                    .filter((item) => !["released", "archived"].includes(item.status))
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="grid gap-2 text-xs text-slate-400">
                Acceptance description
                <textarea
                  rows={2}
                  maxLength={8000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  className={inputStyle}
                />
              </label>
              <button className={`${primaryStyle} justify-self-start`} disabled={action.isPending}>
                Save requirement
              </button>
            </form>
          )}
        </div>
      )}
    </Panel>
  );
}
