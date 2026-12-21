import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { fetchJson } from "@/lib/fetch-json";
import { type Counts, type Project, type ProjectId, type ProjectItems, type ProjectList } from "@/lib/projects";
import { button, field, Modal, primary } from "./case-library/ui";
import Icon from "./navbar/Icon";
import { useSidebarMenu } from "./navbar/useSidebar";
import "./projects.css";

export function writeProject<T>(path: string, method: string, data?: object, workspaceId?: string) {
  return fetchJson<T>("/api/projects" + path, {
    method,
    headers: { "Content-Type": "application/json", ...(workspaceId ? { "X-Workspace": workspaceId } : {}) },
    body: JSON.stringify(data),
  });
}
export function countText(counts: Counts) {
  return [
    counts.tests + (counts.tests === 1 ? " test" : " tests"),
    counts.suites + (counts.suites === 1 ? " suite" : " suites"),
    counts.testCases + (counts.testCases === 1 ? " case" : " cases"),
    ...(counts.releases ? [counts.releases + (counts.releases === 1 ? " release" : " releases")] : []),
    ...(counts.testPlanTemplates
      ? [counts.testPlanTemplates + (counts.testPlanTemplates === 1 ? " template" : " templates")]
      : []),
    ...(counts.requirements
      ? [counts.requirements + (counts.requirements === 1 ? " requirement" : " requirements")]
      : []),
  ].join(" · ");
}

const Projects = createContext<{
  projectId: ProjectId;
  name: string;
  filtered: boolean;
  failed: boolean;
  projects: Project[];
  unassigned?: Counts;
  manage: boolean;
  choose: (value: ProjectId) => void;
  notify: (message: string) => void;
  refresh: () => Promise<void>;
} | null>(null);

export function useProjects() {
  const value = useContext(Projects);
  if (!value) throw new Error("The project picker requires a workspace.");
  return value;
}

function stored(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function save(key: string, id: string) {
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    /* Private session. */
  }
}

export function ProjectProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const key = "testimprint:project:" + user?.id + ":" + workspace?.id;
  const { pathname, searchStr } = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["projects", workspace?.id],
    queryFn: ({ signal }) =>
      fetchJson<ProjectList>("/api/projects", { signal, headers: { "X-Workspace": workspace!.id } }),
    enabled: !!workspace,
    staleTime: 15000,
    refetchInterval: 60000,
  });
  const [notice, notify] = useState("");
  const [selection, setSelection] = useState(() => stored(key));
  const params = new URLSearchParams(searchStr);
  const value = params.get("project") ?? selection;
  const projects = query.data?.projects ?? [];
  const current = projects.find((p) => p.id === value);
  const invalid = !!value && value !== "none" && !!query.data && !current;
  const projectId = invalid || !value ? undefined : value === "none" ? null : value;
  const name =
    projectId === undefined ? "All projects" : projectId === null ? "No project" : (current?.name ?? "Project");
  const scoped =
    /^\/dashboard(?:\/(?:flows|runs|test-cases|suites|healing|schedules|releases|requirements|test-plans))?\/?$/.test(
      pathname,
    ) ||
    (pathname === "/dashboard/quality" && ["incidents", "reviews"].includes(params.get("tab") ?? ""));
  const hasProject = params.has("project");
  const loaded = !!query.data;
  const syncUrl = useCallback(
    (project?: string) => {
      void navigate({
        to: ".",
        search: (prev) => ({ ...prev, project: project || undefined }),
        replace: true,
        resetScroll: false,
      });
    },
    [navigate],
  );
  function choose(id: ProjectId) {
    const next = id === null ? "none" : (id ?? "");
    save(key, next);
    setSelection(next);
    if (scoped || hasProject) syncUrl(next);
  }
  useEffect(() => {
    if (!loaded) return;
    const next = invalid ? "" : value;
    if (invalid) notify("That project is unavailable. Showing all projects.");
    save(key, next);
    setSelection(next);
    if ((invalid && hasProject) || (scoped && next && !hasProject)) syncUrl(next);
  }, [value, invalid, key, loaded, scoped, hasProject, syncUrl]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(""), 6500);
    return () => clearTimeout(timer);
  }, [notice]);
  async function refresh() {
    await Promise.all(
      [
        "projects",
        "flows",
        "suites",
        "test-cases",
        "case-library",
        "runs",
        "planning",
        "healing",
        "schedules",
        "quality",
        "dashboard",
      ].map((prefix) => client.invalidateQueries({ queryKey: [prefix] })),
    );
  }
  return (
    <Projects.Provider
      value={{
        projectId,
        name,
        filtered: scoped,
        failed: query.isError,
        projects,
        unassigned: query.data?.unassigned,
        manage: can(workspace, "flows:write"),
        choose,
        notify,
        refresh,
      }}
    >
      {children}
      {notice && (
        <div className="project-toast" role="status">
          {notice}
          <button aria-label="Dismiss" onClick={() => notify("")}>
            ×
          </button>
        </div>
      )}
    </Projects.Provider>
  );
}

export function ProjectScope() {
  const { projectId, name, choose, filtered } = useProjects();
  const { pathname } = useLocation();
  if (projectId === undefined || pathname === "/dashboard/projects") return null;
  return (
    <div className="project-scope">
      <Icon name="folder" />
      {filtered ? (
        <>
          <strong>{name}</strong>
          {projectId === null && "Items without an assigned project"}
        </>
      ) : (
        "Showing all projects on this page."
      )}
      <button onClick={() => choose(undefined)}>Clear project filter</button>
    </div>
  );
}

export function ProjectPicker({ collapsed, onNavigate }: { collapsed: boolean; onNavigate: () => void }) {
  const { projectId, name, projects, unassigned, choose, manage } = useProjects();
  const { open, setOpen, trigger, panel } = useSidebarMenu(collapsed);
  const [search, setSearch] = useState("");
  const options = [
    { id: undefined, name: "All projects", counts: undefined },
    ...projects,
    { id: null, name: "No project", counts: unassigned },
  ];
  return (
    <div className="sidebar-workspace project-picker">
      <button
        type="button"
        className="sidebar-switch"
        ref={trigger}
        aria-label={"Project: " + name}
        aria-expanded={open}
        title={name}
        data-rail-hint={collapsed ? name : undefined}
        onClick={() => {
          setSearch("");
          setOpen(!open);
        }}
      >
        <Icon name="folder" />
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <Icon name="down" />
          </>
        )}
      </button>
      {open && (
        <div
          className="sidebar-workspaces project-popover"
          role="dialog"
          aria-label="Choose project"
          ref={panel}
          onKeyDown={(event) => {
            if (event.key !== "Tab") return;
            const nodes = panel.current!.querySelectorAll<HTMLElement>("input,button,a");
            if (event.shiftKey && event.target === nodes[0]) {
              event.preventDefault();
              nodes[nodes.length - 1].focus();
            } else if (!event.shiftKey && event.target === nodes[nodes.length - 1]) {
              event.preventDefault();
              nodes[0].focus();
            }
          }}
        >
          <input
            className={field}
            type="search"
            aria-label="Search projects"
            placeholder="Search projects"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {options
            .filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()))
            .map((item) => (
              <button
                key={item.name + item.id}
                aria-pressed={projectId === item.id}
                onClick={() => {
                  choose(item.id);
                  setOpen(false);
                  trigger.current?.focus();
                  onNavigate();
                }}
              >
                <span>{item.name}</span>
                {item.counts && <small>{countText(item.counts)}</small>}
              </button>
            ))}
          <hr />
          {manage && (
            <Link
              to="/dashboard/projects"
              search={{ create: true }}
              onClick={() => {
                setOpen(false);
                onNavigate();
              }}
            >
              + New project
            </Link>
          )}
          <Link
            to="/dashboard/projects"
            search={{}}
            onClick={() => {
              setOpen(false);
              onNavigate();
            }}
          >
            Manage projects
          </Link>
        </div>
      )}
    </div>
  );
}

export function ProjectBadge({ id, force }: { id: ProjectId; force?: boolean }) {
  const { projects, projectId } = useProjects();
  if (!force && (projectId !== undefined || !projects.length)) return null;
  const name = projects.find((project) => project.id === id)?.name ?? "No project";
  return (
    <span className="project-badge" title={name}>
      {name}
    </span>
  );
}

// An open form follows the picker until a destination is explicitly chosen.
export function useDraftProject() {
  const { projectId } = useProjects();
  const [choice, setChoice] = useState<{ scope: ProjectId; value: ProjectId }>();
  const value = choice && choice.scope === projectId ? choice.value : projectId;
  const select = (next: ProjectId) => setChoice({ scope: projectId, value: next });
  return [value, select] as const;
}

export function ProjectSelect({
  value,
  onChange,
  label = "Project",
  allowCreate,
  preserve,
  disabled,
}: {
  value: ProjectId;
  onChange: (id: string | null) => void;
  label?: string;
  allowCreate?: boolean;
  preserve?: () => void;
  disabled?: boolean;
}) {
  const { projects, manage } = useProjects();
  return (
    <select
      className="project-select"
      aria-label={label}
      value={preserve && value === undefined ? "preserve" : (value ?? "")}
      onChange={(e) => (e.target.value === "preserve" && preserve ? preserve() : onChange(e.target.value || null))}
      disabled={disabled}
    >
      {preserve && <option value="preserve">Keep current assignments</option>}
      <option value="">No project</option>
      {projects.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
      {allowCreate && manage && <option value="new">+ New project…</option>}
    </select>
  );
}

const permissions = {
  flowIds: "flows:write",
  suiteIds: "suites:write",
  testCaseIds: "cases:write",
  releaseIds: "planning:write",
  requirementIds: "planning:write",
} as const;

export function MoveProject({
  kind,
  ids,
  clear,
  initial,
}: {
  kind: ProjectItems;
  ids: string[];
  clear: () => void;
  initial?: ProjectId;
}) {
  const { user } = useAuth();
  const { refresh, notify } = useProjects();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<ProjectId>(initial);
  const [includeTests, setTests] = useState(true);
  const [includeCases, setCases] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canTests = kind === "suiteIds" && can(user?.activeWorkspace, "flows:write");
  const canCases = (kind === "flowIds" || (canTests && includeTests)) && can(user?.activeWorkspace, "cases:write");
  async function move(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    try {
      let projectId = target ?? null;
      if (target === "new") {
        const { project } = await writeProject<{ project: Project }>("", "POST", { name: new FormData(form).get("name") });
        projectId = project.id;
        setTarget(projectId);
        await refresh();
      }
      const { moved, skipped } = await writeProject<{
        moved: Omit<Counts, "testPlanTemplates">;
        skipped: { tests: number; testCases: number };
      }>(
        "/move",
        "POST",
        {
          projectId,
          [kind]: ids,
          includeSuiteTests: canTests && includeTests,
          includeLinkedCases: canCases && includeCases,
        },
      );
      setOpen(false);
      clear();
      const skippedCount = skipped.tests + skipped.testCases;
      const total = Object.values(moved).reduce((sum, count) => sum + count, 0);
      notify(
        "Moved " +
          total +
          (total === 1 ? " item." : " items.") +
          (skippedCount
            ? " Left " +
              skippedCount +
              (skippedCount === 1 ? " linked item in its project." : " linked items in their other projects.")
            : ""),
      );
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!can(user?.activeWorkspace, permissions[kind])) return null;
  return (
    <>
      <button
        type="button"
        className={button}
        disabled={!ids.length || ids.length > 500}
        onClick={() => {
          setTarget(initial);
          setError("");
          setOpen(true);
        }}
      >
        Move to project…
      </button>
      {ids.length > 500 && <span>Move up to 500 items at a time.</span>}
      {open && (
        <Modal title="Move to project" busy={busy} close={() => setOpen(false)} error={error}>
          <form
            className="grid gap-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void move(e.currentTarget);
            }}
          >
            <label className="grid gap-2">
              Destination for {ids.length} selected
              <ProjectSelect value={target} onChange={setTarget} allowCreate />
            </label>
            {target === "new" && (
              <label className="grid gap-2">
                Project name
                <input className={field} required name="name" maxLength={100} autoFocus />
              </label>
            )}
            {canTests && (
              <label>
                <input type="checkbox" checked={includeTests} onChange={(e) => setTests(e.target.checked)} /> Also
                move the tests in these suites
              </label>
            )}
            {canCases && (
              <label>
                <input type="checkbox" checked={includeCases} onChange={(e) => setCases(e.target.checked)} /> Also
                move their linked test cases
              </label>
            )}
            {(canTests || canCases) && (
              <p className="text-xs text-slate-400">Items already assigned to another project will stay there.</p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" className={primary} disabled={busy}>
                Move
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

export function useProjectSelection(kind: ProjectItems, rows: { id: string }[]) {
  const { user } = useAuth();
  const [selected, setSelected] = useState(new Set<string>());
  const editable = can(user?.activeWorkspace, permissions[kind]);
  const ids = rows.map((row) => row.id).filter((id) => selected.has(id));
  const all = !!rows.length && ids.length === rows.length;
  function check(id: string, label: string) {
    if (!editable) return null;
    return (
      <input
        className="project-checkbox"
        type="checkbox"
        checked={selected.has(id)}
        aria-label={"Select " + label}
        onChange={(e) => {
          const next = new Set(selected);
          if (e.target.checked) next.add(id);
          else next.delete(id);
          setSelected(next);
        }}
      />
    );
  }
  const controls = editable && !!rows.length && (
    <div className="project-controls">
      <label>
        <input
          className="project-checkbox"
          type="checkbox"
          checked={all}
          onChange={() => setSelected(new Set(all ? [] : rows.map((row) => row.id)))}
        />{" "}
        Select all matching
      </label>
      {ids.length > 0 && (
        <>
          <strong>{ids.length} selected</strong>
          <MoveProject kind={kind} ids={ids} clear={() => setSelected(new Set())} />
        </>
      )}
    </div>
  );
  return { check, controls };
}

export function ItemProject({ item, kind }: { item: { id: string; projectId?: ProjectId }; kind: ProjectItems }) {
  const { user } = useAuth();
  const { projects, refresh, notify } = useProjects();
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState(item.projectId);
  useEffect(() => setId(item.projectId), [item.projectId, item.id]);
  if (!projects.length) return null;
  if (!can(user?.activeWorkspace, permissions[kind])) return <ProjectBadge id={id} force />;
  async function move(projectId: string | null) {
    setBusy(true);
    try {
      await writeProject("/move", "POST", { [kind]: [item.id], projectId });
      setId(projectId);
      await refresh();
      notify("Project updated.");
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <ProjectSelect value={id} onChange={move} disabled={busy} />;
}
