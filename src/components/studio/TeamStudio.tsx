import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ActiveWorkspace } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { lanes, widgets, type Widget, type Task, type Team } from "@/lib/team-studio";
import { btn, primary, field, panel, heading, muted, row, useAction, request } from "./shared";
import { Glyph, titleCase } from "../run-history/presentation";
import Icon from "../navbar/Icon";
import ReleaseReports from "./ReleaseReports";

type Context = {
  workspace: ActiveWorkspace;
  team: Team;
  refresh: () => Promise<unknown>;
};
type Draft = Omit<Task, "id" | "version"> & Partial<Pick<Task, "id" | "version">>;
const newTask: Draft = {
  name: "",
  status: "Backlog",
  data: { assigneeId: null, priority: "medium", caseId: null, due: "" },
};
const priorities: Record<string, string> = {
  critical: "text-rose-300",
  high: "text-amber-300",
  medium: "text-cyan-300",
  low: "text-slate-400",
};
const pill = ["bg-slate-400", "bg-cyan-300", "bg-amber-300", "bg-emerald-300"];
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export default function TeamStudio({
  workspace,
  tab,
}: {
  workspace: ActiveWorkspace;
  tab: "overview" | "board" | "reports";
}) {
  const query = useQuery({
    queryKey: ["team-studio", workspace.id],
    queryFn: () => request<Team>(workspace.id, "team-studio"),
  });
  if (query.error) return <p role="alert">{query.error.message}</p>;
  if (!query.data) return <p>Loading team…</p>;
  const context = {
    workspace,
    team: query.data,
    refresh: () => query.refetch({ throwOnError: true }),
  };
  return tab === "overview" ? (
    <Dashboard {...context} />
  ) : tab === "reports" ? (
    <ReleaseReports {...context} />
  ) : (
    <Board {...context} />
  );
}

function Board(context: Context) {
  const { workspace, team, refresh } = context;
  const edit = can(workspace, "planning:write");
  const [draft, setDraft] = useState<Draft | null>(null),
    [filter, setFilter] = useState(""),
    [show, setShow] = useState(false);
  const [search, setSearch] = useState("");
  const [hover, setHover] = useState("");
  const { busy, notice, perform } = useAction(refresh);
  const visible = team.tasks.filter(
    (t) =>
      (!filter || (t.data.assigneeId ?? "-") === filter) &&
      t.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const save = (task: Draft) =>
    perform(async () => {
      await request(workspace.id, "team-studio/tasks", task);
      setDraft(null);
    });
  const member = (id: string | null) =>
    team.members.find((m) => m.id === id)?.name ?? (id ? "Former member" : "Unassigned");
  return (
    <div className="space-y-5">
      <div className={row + " justify-between"}>
        <div className={row + " board-filters"}>
          <label className="work-field work-search">
            <Glyph name="search" />
            <input
              type="search"
              aria-label="Search tasks"
              placeholder="Search tasks"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <select
            aria-label="Filter by assignee"
            className={field + " sm:w-56"}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All assignees</option>
            <option value="-">Unassigned</option>
            {team.members.map((m) => (
              <option value={m.id} key={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <span className={muted}>
            {visible.filter((t) => t.status !== "Done").length} open ·{" "}
            {visible.filter((t) => t.status === "Done").length} done
          </span>
        </div>
        {edit && (
          <div className={row}>
            <button className={btn} aria-expanded={show} onClick={() => setShow(!show)}>
              Balance plan work
            </button>
            <button className={primary} disabled={!!draft} onClick={() => setDraft(newTask)}>
              + New task
            </button>
          </div>
        )}
      </div>
      {show && <Balance {...context} />}
      {notice}
      {draft && (
        <form
          className={panel}
          onSubmit={(e) => {
            e.preventDefault();
            void save(draft);
          }}
        >
          <h2 className={heading}>{draft.id ? "Edit task" : "New task"}</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <label className="min-w-0 sm:col-span-2">
              Task title
              <input
                required
                autoFocus
                maxLength={160}
                className={field}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="min-w-0 sm:col-span-2">
              Linked case
              <select
                className={field}
                value={draft.data.caseId ?? ""}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    data: { ...draft.data, caseId: e.target.value || null },
                  })
                }
              >
                <option value="">No linked case</option>
                {team.cases.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0">
              Assignee
              <select
                className={field}
                value={draft.data.assigneeId ?? ""}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    data: { ...draft.data, assigneeId: e.target.value || null },
                  })
                }
              >
                <option value="">Unassigned</option>
                {team.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Priority
              <select
                className={field}
                value={draft.data.priority}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    data: { ...draft.data, priority: e.target.value },
                  })
                }
              >
                {Object.keys(priorities).map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label className="min-w-0">
              Due date
              <input
                className={field}
                type="date"
                value={draft.data.due}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    data: { ...draft.data, due: e.target.value },
                  })
                }
              />
            </label>
            <label>
              Status
              <select
                className={field}
                value={draft.status}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    status: e.target.value as Task["status"],
                  })
                }
              >
                {lanes.map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </label>
          </div>
          <div className={row}>
            <button className={primary} disabled={busy}>
              Save task
            </button>
            <button type="button" className={btn} onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="qa-lanes">
        {lanes.map((lane, i) => {
          const tasks = visible.filter((t) => t.status === lane);
          return (
            <section
              key={lane}
              className={
                "min-w-0 rounded-xl border p-3 " +
                (hover === lane ? "border-cyan-300 bg-cyan-400/5" : "border-white/10 bg-white/[.02]")
              }
              onDragOver={(e) => {
                if (edit && !draft) {
                  e.preventDefault();
                  setHover(lane);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                setHover("");
                const t = visible.find((t) => t.id === e.dataTransfer.getData("application/x-task"));
                if (t && edit && !draft && t.status !== lane) void save({ ...t, status: lane });
              }}
            >
              <h2 className={row + " mb-3 font-semibold text-white"}>
                <span className={"h-2 w-2 rounded-full " + pill[i]} />
                {lane}
                <span className="ml-auto work-count">{tasks.length}</span>
              </h2>
              {tasks.length === 0 && (
                <div className="lane-empty">{search || filter ? "No matching tasks" : "No tasks"}</div>
              )}
              {tasks.map((t) => {
                const linked = team.cases.find((c) => c.id === t.data.caseId);
                return (
                  <article
                    key={t.id}
                    className="mb-2 space-y-2 rounded-lg border border-white/10 bg-white/[.04] p-3 shadow-sm last:mb-0"
                    draggable={edit && !busy && !draft}
                    onDragStart={(e) => e.dataTransfer.setData("application/x-task", t.id)}
                    onDragEnd={() => setHover("")}
                  >
                    <div className={row + " justify-between text-xs"}>
                      <span className={"font-semibold capitalize " + priorities[t.data.priority]}>
                        {t.data.priority}
                      </span>
                      {t.data.due && (
                        <time
                          className={
                            t.data.due < today() && lane !== "Done" ? "text-rose-300" : "text-slate-400"
                          }
                        >
                          {t.data.due}
                        </time>
                      )}
                    </div>
                    <h3 className="break-words font-semibold text-white">{t.name}</h3>
                    {linked && (
                      <a
                        href={"/dashboard/test-cases/" + linked.id}
                        className="block truncate text-xs text-cyan-300"
                      >
                        {linked.title}
                      </a>
                    )}
                    <div className={row + " justify-between border-t border-white/10 pt-2 text-xs"}>
                      <span className="min-w-0 truncate">{member(t.data.assigneeId)}</span>
                      {edit && (
                        <button
                          disabled={!!draft || busy}
                          aria-label={"Edit " + t.name}
                          className="py-1 font-semibold text-cyan-300 disabled:opacity-50"
                          onClick={() => {
                            setDraft(t);
                            window.scrollTo(0, 0);
                          }}
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
              {edit && (
                <button
                  className="lane-add"
                  type="button"
                  disabled={!!draft || busy}
                  aria-label={"Add task to " + lane}
                  onClick={() =>
                    setDraft({
                      ...newTask,
                      status: lane,
                      data: { ...newTask.data, assigneeId: filter && filter !== "-" ? filter : null },
                    })
                  }
                >
                  <Icon name="plus" /> Add task
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

type Assignment = {
  revision: string;
  people: { id: string; load: number; add: number }[];
};
function Balance({ team, workspace, refresh }: Context) {
  const available = team.members.filter((m) => m.available);
  const [chosen, set] = useState(available.map((m) => m.id)),
    [plan, setPlan] = useState(team.plans.find((p) => p.open)?.id ?? "");
  const [preview, review] = useState<Assignment>(),
    [done, setDone] = useState("");
  const { perform, busy, notice } = useAction(refresh);
  const total = team.plans.find((p) => p.id === plan)?.open ?? 0;
  return (
    <section className={panel}>
      <h2 className={heading}>Balance plan work</h2>
      {notice}
      {done && (
        <p role="status" className="text-emerald-300">
          {done}
        </p>
      )}
      <p>
        Assign open, unassigned cases to reviewers with the smallest workload across active and draft plans.
        Existing assignments stay in place.
      </p>
      <select
        disabled={busy}
        aria-label="Test plan"
        value={plan}
        className={field}
        onChange={(e) => {
          setPlan(e.target.value);
          review(undefined);
          setDone("");
        }}
      >
        <option value="">Choose a plan with unassigned cases</option>
        {team.plans
          .filter((p) => p.open)
          .map((p) => (
            <option key={p.id} value={p.id}>
              <span>{p.name}</span>
              <small>{p.open} unassigned</small>
            </option>
          ))}
      </select>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {available.map((m) => {
          const person = preview?.people.find((p) => p.id === m.id);
          return (
            <label key={m.id} className={row + " rounded-lg border border-white/10 p-2"}>
              <input
                type="checkbox"
                disabled={busy}
                checked={chosen.includes(m.id)}
                onChange={(e) => {
                  set(e.target.checked ? [...chosen, m.id] : chosen.filter((id) => id !== m.id));
                  review(undefined);
                }}
              />
              {m.name} · {person?.load ?? m.load} open{" "}
              {person && <strong className="text-cyan-300">+{person.add}</strong>}
            </label>
          );
        })}
      </div>
      <button
        className={primary}
        disabled={!total || !chosen.length || busy}
        onClick={() =>
          void perform(async () => {
            const res = await request<Assignment>(workspace.id, "team-studio/balance", {
              planId: plan,
              people: chosen,
              revision: preview?.revision,
            });
            if (preview) {
              setDone("Assigned " + total + " cases.");
              setPlan("");
              review(undefined);
            } else review(res);
          }, !!preview)
        }
      >
        {preview ? "Assign " + total + " cases" : "Preview assignments"}
      </button>
    </section>
  );
}

function Dashboard({ workspace, team, refresh }: Context) {
  const [draft, update] = useState<Widget[]>(),
    [version, setVersion] = useState(0);
  const { busy, notice, perform } = useAction(refresh);
  const layout = draft ?? team.layout;
  const open = team.tasks.filter((t) => t.status !== "Done");
  const deadlines = open
    .filter((t) => t.data.due)
    .sort((a, b) => a.data.due.localeCompare(b.data.due))
    .slice(0, 5);
  function move(from: number, to: number) {
    const items = [...layout];
    items.splice(to, 0, ...items.splice(from, 1));
    update(items);
  }
  function content(name: Widget["name"]) {
    switch (name) {
      case "Case library":
        return (
          <a href="/dashboard/test-cases" className="widget-count">
            <strong>{team.cases.length}</strong> test cases <Glyph name="right" />
          </a>
        );
      case "Work queue":
        return (
          <a href="/dashboard/studio?tab=board" className="widget-count">
            <strong>{open.length}</strong> open ·{" "}
            {open.filter((t) => t.data.due && t.data.due < today()).length} overdue <Glyph name="right" />
          </a>
        );
      case "Releases":
        return team.releases.slice(0, 5).map((r) => (
          <a key={r.id} className="widget-row" href={"/dashboard/releases/" + r.id}>
            <span>{r.name}</span> <small data-state={r.status}>{titleCase(r.status)}</small>
          </a>
        ));
      case "Plan assignments":
        return team.plans.slice(0, 5).map((p) => (
          <a key={p.id} className="widget-row" href={"/dashboard/test-plans/" + p.id}>
            <span>{p.name}</span>
            <small>{p.open} unassigned</small>
          </a>
        ));
      case "Upcoming deadlines":
        return deadlines.map((t) => (
          <p key={t.id} className="truncate">
            {t.data.due} · {t.name}
          </p>
        ));
      case "Recent runs":
        return team.runs.slice(0, 5).map((r) => (
          <a key={r.id} href={"/dashboard/runs/" + r.id} className="widget-row">
            <time dateTime={r.createdAt}>
              {new Date(r.createdAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
            <small data-state={r.status}>{titleCase(r.status)}</small>
          </a>
        ));
    }
  }
  return (
    <div className="space-y-4">
      {notice}
      <div className={row + " justify-between"}>
        <span>Your layout is private to this workspace.</span>
        {draft ? (
          <div className={row}>
            <button className={btn} onClick={() => update(undefined)}>
              Cancel
            </button>
            <button
              className={primary}
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await request(workspace.id, "team-studio/layout", {
                    layout,
                    version,
                  });
                  update(undefined);
                })
              }
            >
              Save layout
            </button>
          </div>
        ) : (
          <button
            className={btn}
            onClick={() => {
              update(team.layout);
              setVersion(team.layoutVersion);
            }}
          >
            Customize
          </button>
        )}
      </div>
      {draft && (
        <div className={row}>
          {widgets
            .filter((name) => !layout.some((w) => w.name === name))
            .map((name) => (
              <button key={name} className={btn} onClick={() => update([...layout, { name, width: 1 }])}>
                + {name}
              </button>
            ))}
        </div>
      )}
      <div className="studio-widgets grid gap-4 lg:grid-cols-3">
        {layout.map(({ name, width }, i) => {
          const body = content(name);
          return (
            <section
              key={name}
              draggable={!!draft}
              onDragStart={(e) => e.dataTransfer.setData("application/x-widget", name)}
              onDragOver={(e) => draft && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const from = layout.findIndex((w) => w.name === e.dataTransfer.getData("application/x-widget"));
                if (draft && from >= 0) move(from, i);
              }}
              className={panel + (width === 3 ? " lg:col-span-3" : width === 2 ? " lg:col-span-2" : "")}
            >
              <h2 className={heading}>
                <Icon
                  name={
                    name === "Case library"
                      ? "case"
                      : name === "Recent runs"
                        ? "run"
                        : name === "Upcoming deadlines"
                          ? "bell"
                          : name === "Work queue"
                            ? "suite"
                            : "doc"
                  }
                />
                {name}
              </h2>
              <div>
                {Array.isArray(body) && !body.length ? <p className={muted}>Nothing to show yet</p> : body}
              </div>
              {draft && (
                <div className={row}>
                  <button
                    aria-label={"Move " + name + " earlier"}
                    className={btn}
                    disabled={!i}
                    onClick={() => move(i, i - 1)}
                  >
                    ←
                  </button>
                  <button
                    aria-label={"Move " + name + " later"}
                    className={btn}
                    disabled={i === layout.length - 1}
                    onClick={() => move(i, i + 1)}
                  >
                    →
                  </button>
                  <select
                    aria-label={name + " width"}
                    className={btn + " bg-obsidian"}
                    value={width}
                    onChange={(e) =>
                      update(
                        layout.map((w) =>
                          w.name === name
                            ? {
                                name,
                                width: Number(e.target.value) as Widget["width"],
                              }
                            : w,
                        ),
                      )
                    }
                  >
                    <option value="1">Third</option>
                    <option value="2">Two thirds</option>
                    <option value="3">Full width</option>
                  </select>
                  <button
                    className={btn}
                    disabled={layout.length === 1}
                    onClick={() => update(layout.filter((w) => w.name !== name))}
                  >
                    Hide
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
