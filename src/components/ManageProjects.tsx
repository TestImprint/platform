import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import type { Counts, Project } from "@/lib/projects";
import { Modal } from "./case-library/ui";
import Icon from "./navbar/Icon";
import { useSidebarMenu } from "./navbar/useSidebar";
import { countText, useProjects, writeProject } from "./Projects";
import "./workspace-page.css";
import "./project-directory.css";

const field = "work-field";
const button = "work-control";
const primary = button + " work-primary";

const resources = [
  { key: "tests", label: "Tests", to: "/dashboard/flows", icon: "run", permission: "flows:write" },
  { key: "suites", label: "Suites", to: "/dashboard/suites", icon: "suite", permission: "suites:write" },
  {
    key: "testCases",
    label: "Test cases",
    to: "/dashboard/test-cases",
    icon: "case",
    permission: "cases:write",
  },
  {
    key: "releases",
    label: "Releases",
    to: "/dashboard/releases",
    icon: "workspace",
    permission: "planning:write",
  },
  {
    key: "testPlanTemplates",
    label: "Templates",
    to: "/dashboard/releases",
    icon: "case",
    permission: "planning:write",
  },
  {
    key: "requirements",
    label: "Requirements",
    to: "/dashboard/requirements",
    icon: "doc",
    permission: "planning:write",
  },
] as const;
type Resource = (typeof resources)[number];

function projectSearch(key: Resource["key"], project: string) {
  return key === "testPlanTemplates" ? { project, tab: "templates" as const } : { project };
}

function total(counts: Counts) {
  return resources.reduce((sum, r) => sum + counts[r.key], 0);
}

function items(n: number) {
  return n.toLocaleString() + (n === 1 ? " item" : " items");
}

type Editor = { project?: Project; deleting?: boolean };
export function ManageProjects({ create }: { create?: boolean }) {
  const { projects, projectId, choose, unassigned, failed, manage, refresh, notify } = useProjects();
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("name");
  const query = search.trim().toLowerCase();
  const visible = projects.filter((item) =>
    (item.name + " " + item.description).toLowerCase().includes(query),
  );
  visible.sort((a, b) => {
    if (sort === "size") return total(b.counts) - total(a.counts);
    if (sort === "recent") return b.updatedAt.localeCompare(a.updatedAt);
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
  const [editor, setEditor] = useState<Editor | null>(create && manage ? {} : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const project = editor?.project;
  function close() {
    setEditor(null);
    setError("");
    if (create) void navigate({ to: "/dashboard/projects", search: {}, replace: true });
  }
  async function submit(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    try {
      if (editor?.deleting && project) {
        const { moved } = await writeProject<{ moved: Counts }>(
          "/" + project.id,
          "DELETE",
          undefined,
          workspace?.id,
        );
        if (projectId === project.id) choose(undefined);
        notify("Moved to No project · " + countText(moved));
      } else {
        const { project: saved } = await writeProject<{ project: Project }>(
          project ? "/" + project.id : "",
          project ? "PATCH" : "POST",
          Object.fromEntries(new FormData(form)),
          workspace?.id,
        );
        await refresh();
        if (!project) choose(saved.id);
        setSearch("");
        notify(project ? "Project updated." : "Created " + saved.name + ".");
      }
      if (editor?.deleting) await refresh();
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="work-page project-manager">
      <header className="work-head">
        <h1 className="font-display">Projects</h1>
        {manage && (
          <button className={primary} onClick={() => setEditor({})}>
            <Icon name="plus" /> New project
          </button>
        )}
        <p>Organize tests, suites and release plans for {workspace?.name}.</p>
      </header>
      {failed && (
        <p className="pd-error" role="alert">
          Couldn’t load the latest projects.{" "}
          <button className="underline" onClick={() => void refresh()}>
            Retry
          </button>
        </p>
      )}
      {!unassigned ? (
        !failed && <p role="status">Loading projects…</p>
      ) : (
        <>
          <Unassigned counts={unassigned} />
          <div className="pd-tools">
            <h2 className="work-heading" aria-live="polite">
              {query ? "Matching projects" : "All projects"}{" "}
              <span className="work-count">{visible.length}</span>
            </h2>
            {!!projects.length && (
              <>
                <label className="work-search work-field">
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="2"
                    fill="none"
                    aria-hidden="true"
                  >
                    <circle cx="10" cy="10" r="7" />
                    <path d="m15 15 6 6" />
                  </svg>
                  <input
                    type="search"
                    aria-label="Search projects"
                    placeholder="Search projects"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                <label className="pd-sort">
                  <svg
                    width="17"
                    height="17"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path d="M4 6h10M4 11h7M4 16h4m10-9v12m-4-4 4 4 4-4" />
                  </svg>
                  <select
                    className="work-control"
                    aria-label="Sort projects"
                    value={sort}
                    onChange={(e) => setSort(e.target.value)}
                  >
                    <option value="name">Name A–Z</option>
                    <option value="size">Most items</option>
                    <option value="recent">Last edited</option>
                  </select>
                  <Icon name="down" />
                </label>
              </>
            )}
          </div>
          {visible.length ? (
            <div className="pd-list">
              <div className="pd-grid pd-columns" aria-hidden="true">
                <span>Project</span>
                {resources.map((r) => (
                  <span key={r.key}>{r.label}</span>
                ))}
              </div>
              {visible.map((item) => (
                <article key={item.id} className="pd-grid pd-item" aria-label={item.name}>
                  <div className="pd-identity">
                    <span className="pd-folder">
                      <Icon name="folder" />
                    </span>
                    <div>
                      <h3>
                        <Link to="/dashboard/flows" search={{ project: item.id }}>
                          {item.name}
                        </Link>
                        {item.id === projectId && <span className="project-badge">Current</span>}
                      </h3>
                      {item.description && <p title={item.description}>{item.description}</p>}
                    </div>
                  </div>
                  {resources.map(({ key, label, to }) => (
                    <Link
                      key={key}
                      className="pd-number"
                      to={to}
                      search={projectSearch(key, item.id)}
                      aria-label={label + " · " + item.counts[key] + " in " + item.name}
                      title={"Open " + label.toLowerCase()}
                      data-empty={item.counts[key] === 0}
                    >
                      {item.counts[key].toLocaleString()}
                      <span>{label}</span>
                    </Link>
                  ))}
                  {manage && <Actions item={item} edit={setEditor} />}
                </article>
              ))}
            </div>
          ) : (
            <div className="pd-empty" role="status">
              {projects.length ? (
                <>
                  <strong>No projects match your search</strong>
                  <button className="work-link" onClick={() => setSearch("")}>
                    Clear search
                  </button>
                </>
              ) : (
                <>
                  <strong>No projects yet</strong>
                  <p>
                    {manage
                      ? "Create a project to group related tests, cases and releases."
                      : "Projects created by your team will appear here."}
                  </p>
                </>
              )}
            </div>
          )}
        </>
      )}
      {editor && (
        <Modal
          title={editor.deleting ? "Delete project" : project ? "Edit project" : "New project"}
          busy={busy}
          error={error}
          close={close}
        >
          <form
            className="grid gap-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget);
            }}
          >
            {editor.deleting && project ? (
              <p>
                Deleting <strong>{project.name}</strong> moves these items to No project. All history stays
                available.
                <br />
                {countText(project.counts)}
              </p>
            ) : (
              <>
                <label className="grid gap-2">
                  Project name
                  <input
                    className={field}
                    autoFocus
                    required
                    maxLength={100}
                    name="name"
                    defaultValue={project?.name}
                  />
                </label>
                <label className="grid gap-2">
                  Description
                  <textarea
                    className={field}
                    name="description"
                    maxLength={2000}
                    defaultValue={project?.description}
                  />
                </label>
              </>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={close}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className={editor.deleting ? button + " pd-danger" : primary}
              >
                {editor.deleting ? "Delete project" : project ? "Save changes" : "Create project"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

function Actions({ item, edit }: { item: Project; edit: (editor: Editor) => void }) {
  const { user } = useAuth();
  const { open, setOpen, trigger, panel } = useSidebarMenu(false);
  const canDelete = resources.every((r) => !item.counts[r.key] || can(user?.activeWorkspace, r.permission));

  function select(deleting: boolean) {
    trigger.current?.focus();
    setOpen(false);
    edit({ project: item, deleting });
  }
  return (
    <div className="pd-actions">
      <button
        ref={trigger}
        aria-expanded={open}
        aria-label={"Actions for " + item.name}
        onClick={() => setOpen(!open)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
          <circle cx="5" cy="12" r="1.75" />
          <circle cx="12" cy="12" r="1.75" />
          <circle cx="19" cy="12" r="1.75" />
        </svg>
      </button>
      {open && (
        <div ref={panel}>
          <button onClick={() => select(false)}>Edit</button>
          {canDelete && (
            <button className="pd-danger" onClick={() => select(true)}>
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Unassigned({ counts }: { counts: Counts }) {
  const { user } = useAuth();
  const { projects, projectId } = useProjects();
  const [assigning, setAssigning] = useState(false);
  const nonempty = resources.filter((r) => counts[r.key] > 0);
  const allowed = nonempty.filter((r) => can(user?.activeWorkspace, r.permission));
  const n = total(counts);
  return (
    <article className="pd-inbox" aria-label="No project" data-empty={!n}>
      <div className="pd-art" aria-hidden="true" />
      <div className="pd-inbox-body">
        <div className="pd-kicker">
          <Link to="/dashboard/flows" search={{ project: "none" }}>
            No project
            <Icon name="next" />
          </Link>
          {projectId === null && <span className="project-badge">Current</span>}
        </div>
        <h2 className="font-display">
          {n
            ? n.toLocaleString() + (n === 1 ? " unassigned item" : " unassigned items")
            : "No unassigned items"}
        </h2>
        {n > 0 && (
          <div className="pd-links">
            {nonempty.map(({ key, to, label, icon }) => (
              <Link key={key} to={to} search={projectSearch(key, "none")}>
                <Icon name={icon} />
                <strong>{counts[key].toLocaleString()}</strong>
                {(counts[key] === 1 ? label.slice(0, -1) : label).toLowerCase()}
              </Link>
            ))}
          </div>
        )}
      </div>
      {projects.length > 0 && allowed.length > 0 && (
        <button className="work-control pd-assign" onClick={() => setAssigning(true)}>
          <Icon name="folder" /> Assign items
        </button>
      )}
      {assigning && <AssignItems counts={counts} allowed={allowed} close={() => setAssigning(false)} />}
    </article>
  );
}

type Preview = { revision: string; counts: Counts };

function AssignItems({ counts, allowed, close }: { counts: Counts; allowed: Resource[]; close: () => void }) {
  const { projects, projectId, refresh, notify } = useProjects();
  const { user } = useAuth();
  const [target, setTarget] = useState(projectId ?? (projects.length === 1 ? projects[0].id : ""));
  const [selected, setSelected] = useState<(keyof Counts)[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (preview) summary.current?.focus();
  }, [preview]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const project = projects.find((p) => p.id === target);
  const kinds = allowed.filter((r) => selected.includes(r.key)).map((r) => r.key);
  const ready = project && kinds.length > 0 && kinds.length === selected.length;

  async function submit() {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    const data = { projectId: target, kinds, revision: preview?.revision };
    try {
      if (preview) {
        const { moved } = await writeProject<{ moved: Counts }>(
          "/assign-unassigned",
          "POST",
          data,
          user?.activeWorkspace?.id,
        );
        notify("Assigned " + items(total(moved)) + " to " + project.name + ".");
        close();
        await refresh();
      } else {
        const result = await writeProject<Preview>(
          "/assign-unassigned",
          "POST",
          data,
          user?.activeWorkspace?.id,
        );
        if (!total(result.counts)) throw new Error("No items are left in this selection.");
        setPreview(result);
      }
    } catch (err) {
      setPreview(undefined);
      setError((err as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Assign items" busy={busy} error={error} close={close}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {preview ? (
          <>
            <p ref={summary} tabIndex={-1}>
              Move {items(total(preview.counts))} from <strong>No project</strong> to{" "}
              <strong>{project?.name ?? "the unavailable project"}</strong>?
            </p>
            <dl className="pd-choices">
              {resources
                .filter((r) => preview.counts[r.key])
                .map(({ key, label, icon }) => (
                  <div key={key}>
                    <dt>
                      <Icon name={icon} />
                      {label}
                    </dt>
                    <dd>{preview.counts[key].toLocaleString()}</dd>
                  </div>
                ))}
            </dl>
            <p className="pd-note">Other projects and existing run history will stay unchanged.</p>
          </>
        ) : (
          <>
            <label className="grid gap-2">
              Destination project
              <select
                className={field}
                aria-label="Destination project"
                value={project ? target : ""}
                onChange={(e) => setTarget(e.target.value)}
              >
                <option value="">Choose a project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend>Choose which unassigned items to move</legend>
              <div className="pd-choices">
                {allowed.map(({ key, label }) => (
                  <label key={key}>
                    <input
                      aria-label={label}
                      type="checkbox"
                      className="project-checkbox"
                      checked={selected.includes(key)}
                      onChange={(e) =>
                        setSelected(e.target.checked ? [...selected, key] : selected.filter((k) => k !== key))
                      }
                    />
                    {label}
                    <span>{counts[key].toLocaleString()}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="pd-note">
              Select a type to include all its unassigned items. You can review up to 10,000 items at once.
            </p>
          </>
        )}
        {((!project && target) || kinds.length !== selected.length) && (
          <p role="alert">The available projects or items changed. Close this dialog and start again.</p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} onClick={preview ? () => setPreview(undefined) : close}>
            {preview ? "Back" : "Cancel"}
          </button>
          <button
            key={preview ? "confirm" : "review"}
            type="submit"
            className={primary}
            disabled={busy || !ready}
          >
            {preview ? "Assign " + items(total(preview.counts)) : "Review assignment"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
