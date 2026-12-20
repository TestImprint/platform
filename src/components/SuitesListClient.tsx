import { useProjectSelection, useProjects, ProjectSelect, ProjectBadge } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { Modal } from "./case-library/ui";
import Icon from "./navbar/Icon";
import { Glyph } from "./run-history/presentation";
import { relativeTime } from "./dashboard-home";
import SyncButton from "./sync/SyncButton";
import "./case-library/workspace.css";

type SuiteSummary = {
  projectId?: string | null;
  id: string;
  name: string;
  description: string | null;
  flowCount?: number;
  caseCount?: number;
  parentId?: string | null;
  _count?: { suiteFlows: number; runs: number; testCases: number };
  runCount?: number;
  updatedAt: string;
};

type Props = {
  suites: SuiteSummary[];
  flows: { id: string }[];
};

const caseTotal = (suite: SuiteSummary) => suite.caseCount ?? suite._count?.testCases ?? 0;
const flowTotal = (suite: SuiteSummary) => suite.flowCount ?? suite._count?.suiteFlows ?? 0;
const runTotal = (suite: SuiteSummary) => suite.runCount ?? suite._count?.runs ?? 0;
const filters = {
  "All suites": () => true,
  "With flows": (s: SuiteSummary) => flowTotal(s) > 0,
  "With cases": (s: SuiteSummary) => caseTotal(s) > 0,
  "Never run": (s: SuiteSummary) => runTotal(s) === 0,
};

export default function SuitesListClient({ suites }: Props) {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "suites:write");
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters>("All suites");
  const [sort, setSort] = useState("updated");
  const client = useQueryClient();
  const names = new Map(suites.map((s) => [s.id, s.name]));
  const peak = suites.reduce((largest, s) => Math.max(largest, runTotal(s)), 1);
  const term = search.trim().toLowerCase();
  const rows = suites
    .filter(
      (s) =>
        filters[filter](s) &&
        [s.name, s.description, names.get(s.parentId ?? "")].some((value) =>
          value?.toLowerCase().includes(term),
        ),
    )
    .sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name, undefined, { numeric: true });
      if (sort === "runs") return runTotal(b) - runTotal(a);
      if (sort === "flows") return flowTotal(b) - flowTotal(a);
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  function reset() {
    setSearch("");
    setFilter("All suites");
  }

  const { projectId } = useProjects();
  const [target, setTarget] = useState(projectId);
  const selection = useProjectSelection("suiteIds", rows);
  async function createSuite() {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setError("");
    try {
      await fetchJson("/api/suites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, projectId: target }),
      });
      await Promise.all(["suites", "case-library", "projects"].map((key) => client.invalidateQueries({ queryKey: [key] })));
      reset();
      setSort("updated");
      setNewName("");
      setShowCreate(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t create the suite.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="tl-workspace">
      <header className="tl-header">
        <h1 className="font-display" aria-label="Manage your test suites">
          Suites
        </h1>
        <Link className="tl-text" to="/dashboard/schedules">
          <Glyph name="calendar" />
          Schedules
        </Link>
        <SyncButton />
        {editable && (
          <button
            type="button"
            className="tl-btn tl-primary"
            onClick={() => {
              setShowCreate(true);
              setError("");
            }}
          >
            <Icon name="plus" />
            New suite
          </button>
        )}
      </header>
      <div className="tl-scope" role="group" aria-label="Filter suites">
        {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => (
          <button key={key} type="button" aria-pressed={key === filter} onClick={() => setFilter(key)}>
            {key === "Never run" ? (
              <Glyph name="pending" circle />
            ) : (
              <Icon name={key === "With flows" ? "run" : key === "With cases" ? "case" : "suite"} />
            )}
            {key}
            <strong>{suites.filter(filters[key]).length}</strong>
          </button>
        ))}
      </div>
      <div className="tl-tools">
        <label className="tl-search">
          <Glyph name="search" />
          <input
            type="search"
            aria-label="Search suites"
            placeholder="Search suites or descriptions"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label className="tl-sort">
          <Glyph name="sort" />
          <select aria-label="Sort suites" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="updated">Last updated</option>
            <option value="name">Name</option>
            <option value="runs">Most runs</option>
            <option value="flows">Most flows</option>
          </select>
        </label>
      </div>
      {rows.length > 0 ? (
        <div className="tl-suites">
          {selection.controls}
          <div className="tl-suite-grid tl-headings" aria-hidden="true">
            <span>Suite</span>
            <span>Cases</span>
            <span>Flows</span>
            <span>Runs</span>
            <span>Updated</span>
          </div>
          <ul aria-label="Suites">
            {rows.map((s) => (
              <li key={s.id} className="project-row">{selection.check(s.id, s.name)}
                <Link to="/dashboard/suites/$id" params={{ id: s.id }} className="tl-suite-grid">
                  <div className="tl-ident">
                    <span className="tl-mark">
                      <Icon name="suite" />
                    </span>
                    <div>
                      {s.parentId && names.has(s.parentId) && <small>{names.get(s.parentId)} /</small>}
                      <strong>{s.name}</strong> <ProjectBadge id={s.projectId} />
                      {s.description && <p title={s.description}>{s.description}</p>}
                    </div>
                  </div>
                  <span>
                    {caseTotal(s)}
                    <span className="tl-units">{caseTotal(s) === 1 ? " case" : " cases"}</span>
                  </span>
                  <span>
                    {flowTotal(s)}
                    <span className="tl-units">{flowTotal(s) === 1 ? " flow" : " flows"}</span>
                  </span>
                  <span className="tl-volume">
                    <span>
                      {runTotal(s)}
                      <span className="tl-units">{runTotal(s) === 1 ? " run" : " runs"}</span>
                    </span>
                    <span aria-hidden="true">
                      <i style={{ width: (100 * runTotal(s)) / peak + "%" }} />
                    </span>
                  </span>
                  <time dateTime={s.updatedAt} title={new Date(s.updatedAt).toLocaleString()}>
                    {relativeTime(s.updatedAt)}
                  </time>
                  <Icon name="next" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="tl-no-suites">
          <Icon name="suite" />
          <h2>{suites.length ? "No matching suites" : "No suites yet"}</h2>
          {suites.length ? (
            <button className="tl-btn" type="button" onClick={reset}>
              Clear filters
            </button>
          ) : (
            editable && <p>Create a suite to group your cases and flows.</p>
          )}
        </div>
      )}
      {editable && showCreate && (
        <Modal title="New suite" close={() => setShowCreate(false)} busy={creating} error={error}>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void createSuite();
            }}
          >
            <label className="grid gap-2 text-sm">
              Suite name
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="New suite name"
                maxLength={200}
                required
                className="tl-field"
              />
            </label>
            <label className="grid gap-2 text-sm">Project<ProjectSelect value={target} onChange={setTarget} /></label>
            <div className="flex justify-end gap-2">
              <button type="button" className="tl-btn" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
              <button type="submit" className="tl-btn tl-primary" disabled={creating || !newName.trim()}>
                {creating ? "Creating…" : "Create Suite"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
