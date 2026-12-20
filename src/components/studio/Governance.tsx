import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { ActiveWorkspace } from "@/lib/auth";
import type { AccessRule, Administration, AuditRow } from "@/lib/team-studio";
import { btn, field, heading, muted, panel, primary, request, row, useAction } from "./shared";
import UpdateCenter from "./UpdateCenter";

type Context = { workspace: ActiveWorkspace; data: Administration; refresh: () => Promise<unknown> };
type Role = AccessRule["role"];
const roles: Role[] = ["viewer", "editor", "admin"];
const twoColumns = "grid min-w-0 gap-5 xl:grid-cols-2";
const success = "text-sm text-emerald-300";
const number = (value: number) => value.toLocaleString();

export default function Governance({ workspace }: { workspace: ActiveWorkspace }) {
  const owner = workspace.role === "owner";
  const sections = ["Usage & limits", ...(owner ? ["Projects", "Directory roles"] : []), "Audit log", "Appliance updates"];
  const { panel: selected } = useSearch({ from: "/dashboard/studio" });
  const navigate = useNavigate();
  const [localTab, setLocalTab] = useState(sections[0]);
  const tab = selected === "updates" ? "Appliance updates" : localTab;
  function setTab(label: string) {
    const updates = label === "Appliance updates";
    if (!updates) setLocalTab(label);
    if (updates || selected) void navigate({
      to: "/dashboard/studio", search: { tab: "admin", panel: updates ? "updates" : undefined }, replace: true,
    });
  }
  const query = useQuery({
    queryKey: ["governance", workspace.id, workspace.role],
    queryFn: () => request<Administration>(workspace.id, "governance"),
    retry: false,
  });
  if (query.error) return <div role="alert" className={panel}>
    <p>{query.error.message}</p>
    <button className={btn} onClick={() => void query.refetch()}>Retry</button>
  </div>;
  if (!query.data) return <p role="status">Loading workspace controls…</p>;
  const context = { workspace, data: query.data, refresh: () => query.refetch({ throwOnError: true }) };
  return <div className="min-w-0 space-y-5">
    <nav aria-label="Workspace controls" className="work-tabs">
      {sections.map(label => <button key={label} aria-pressed={tab === label} onClick={() => setTab(label)}
        >{label}</button>)}
    </nav>
    {tab === "Usage & limits" && <Usage {...context} />}
    {owner && tab === "Projects" && <Projects {...context} />}
    {owner && tab === "Directory roles" && <Directory {...context} />}
    {tab === "Audit log" && <Audit workspace={workspace} />}
    {tab === "Appliance updates" && <UpdateCenter />}
  </div>;
}

function Usage({ workspace, data, refresh }: Context) {
  const { limits, usage } = data;
  const { busy, notice, perform } = useAction(refresh);
  const [saved, setSaved] = useState(false);
  const storage = usage.bytes / 1048576;
  const resources = [
    { label: "Test cases", used: usage.cases, cap: limits.cases, suffix: "" },
    { label: "Artifact storage", used: storage, cap: limits.storageMiB, suffix: " MiB" },
  ];
  return <div className={twoColumns}>
    <section className={panel}>
      <div className={row + " justify-between"}>
        <h2 className={heading}>Current usage</h2>
        <button className={btn} disabled={busy} onClick={() => void perform(refresh, false)}>Refresh</button>
      </div>
      {resources.map(({ label, used, cap, suffix }) => <div key={label} className="work-usage space-y-2">
        <p>{label}</p>
        <p><strong className="work-tally">{used > 0 && used < 0.01 ? "<0.01" : number(used)}{suffix}</strong>
          <span className={muted}> {cap ? "of " + number(cap) + suffix : "· Unlimited"}</span></p>
        {cap > 0 && <div className="h-2 overflow-hidden rounded-full bg-white/10">
          <div className={"h-full " + (used >= cap ? "bg-amber-300" : "bg-cyan-300")} style={{ width: Math.min(100, used / cap * 100) + "%" }} />
        </div>}
        {cap > 0 && used >= cap && <p className="text-amber-300">Limit reached. Increase it or free capacity before adding more.</p>}
      </div>)}
      <p className={muted}>{number(usage.artifacts)} artifacts · {number(usage.expiring)} with an expiry · {number(usage.bytes)} bytes</p>
    </section>
    <form className={panel} onSubmit={e => {
      e.preventDefault();
      const values = new FormData(e.currentTarget);
      setSaved(false);
      void perform(async () => {
        await request(workspace.id, "governance/limits", {
          version: Number(values.get("version")), cases: Number(values.get("cases")),
          storageMiB: Number(values.get("storageMiB")), days: Number(values.get("days")),
        });
        await refresh();
        setSaved(true);
      }, false);
    }}>
      <h2 className={heading}>Quotas and retention</h2>
      <p>Use zero to remove a limit. Lowering a quota keeps existing records and blocks new writes that would exceed it.</p>
      <fieldset key={data.version} className="space-y-3" disabled={busy} onChange={() => setSaved(false)}>
        <input type="hidden" name="version" value={data.version} />
        <label className="block">Maximum test cases<input className={field} type="number" min={0} max={10000000} name="cases" required defaultValue={limits.cases} /></label>
        <label className="block">Maximum artifact storage (MiB)<input className={field} type="number" min={0} max={10000000} name="storageMiB" required defaultValue={limits.storageMiB} /></label>
        <label className="block">Maximum retention (days)<input className={field} type="number" min={0} max={3650} name="days" required defaultValue={limits.days} /></label>
        <p className={muted}>Retention caps new or extended artifact expiry dates. Existing dates and permanent baselines stay unchanged.</p>
        <button className={primary}>Save limits</button>
      </fieldset>
      {notice}
      {saved && <p className={success} role="status">Limits saved.</p>}
    </form>
  </div>;
}

function Projects({ workspace, data, refresh }: Context) {
  const { busy, notice, perform } = useAction(refresh);
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const [created, setCreated] = useState("");
  const [members, setMembers] = useState(new Map<string, Role>());
  const matching = data.members.filter(member => member.name.toLowerCase().includes(search.trim().toLowerCase()));
  const remaining = matching.filter(member => !members.has(member.id));
  function assign(id: string, role?: Role) {
    const next = new Map(members);
    if (role) next.set(id, role);
    else next.delete(id);
    setMembers(next);
  }
  return <div className={twoColumns}>
    <form className={panel} onSubmit={e => {
      e.preventDefault();
      setCreated("");
      void perform(async () => {
        const result = await request<{ id: string }>(workspace.id, "governance/projects", {
          name: name.trim(), members: [...members].map(([userId, role]) => ({ userId, role })),
        });
        setCreated(result.id);
        setName(""); setSearch(""); setMembers(new Map());
      });
    }}>
      <h2 className={heading}>New project workspace</h2>
      <p>You become the owner of a separate workspace. Selected people gain immediate access with the roles below. Future membership and permission changes are independent in each workspace.</p>
      <fieldset disabled={busy} className="space-y-3">
        <label className="block">Project name<input className={field} required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="block">Find a member<input type="search" className={field} value={search} onChange={e => setSearch(e.target.value)} /></label>
        <div className={row}>
          <button className={btn} type="button" disabled={!remaining.length || members.size + remaining.length > 500}
            onClick={() => {
              const next = new Map(members);
              for (const member of remaining) next.set(member.id, "viewer");
              setMembers(next);
            }}>Select all matching</button>
          <button className={btn} type="button" disabled={!members.size} onClick={() => setMembers(new Map())}>Clear all</button>
          <span className={muted} role="status">{members.size} of 500 selected</span>
        </div>
        <ul className="max-h-72 divide-y divide-white/10 overflow-auto">
          {matching.map(member => <li key={member.id} className="grid grid-cols-[1fr_7rem] items-center gap-2 py-2">
            <label className="flex min-w-0 items-center gap-2">
              <input type="checkbox" checked={members.has(member.id)} disabled={members.size >= 500 && !members.has(member.id)}
                onChange={e => assign(member.id, e.target.checked ? "viewer" : undefined)} />
              <span className="break-all">{member.name}</span>
            </label>
            {members.has(member.id) && <select className={field} aria-label={"Role for " + member.name}
              value={members.get(member.id)} onChange={e => assign(member.id, e.target.value as Role)}>
              {roles.map(role => <option key={role}>{role}</option>)}
            </select>}
          </li>)}
          {!matching.length && <li className={muted}>No matching members.</li>}
        </ul>
        <button className={primary} disabled={!name.trim()}>Create project</button>
      </fieldset>
      {notice}
      {created && <p className={success} role="status">Project created. Open it from Project workspaces.</p>}
    </form>
    <section className={panel}>
      <h2 className={heading}>Project workspaces</h2>
      <p className={muted}>Opening a project switches your active workspace and reloads the page.</p>
      {!data.projects.length && <p>No projects created yet.</p>}
      {data.projects.map(project => <div key={project.id} className={row + " justify-between border-t border-white/10 pt-3"}>
        <div className="min-w-0 break-words">
          <p className={project.id === created ? "text-emerald-300" : "text-white"}>{project.name}</p>
          <p className={muted}>{project.people} {project.people === 1 ? "member" : "members"}</p>
        </div>
        <button className={btn} aria-label={"Open " + project.name} disabled={busy} onClick={() => void perform(async () => {
          await request(workspace.id, "workspaces/switch", { workspaceId: project.id });
          window.location.reload();
        }, false)}>Open →</button>
      </div>)}
    </section>
  </div>;
}

function Directory({ workspace, data, refresh }: Context) {
  const [selected, select] = useState(data.connections[0]?.id);
  const conn = data.connections.find(item => item.id === selected);
  const [draft, update] = useState<{ version: number; rules: AccessRule[] }>();
  const [saved, setSaved] = useState(false);
  const [accepted, accept] = useState(false);
  const { busy, notice, perform } = useAction(refresh);
  if (!conn && data.connections.length) return <section className={panel}>
    <p>The connection list changed. Reopen a connection to load its current rules.</p>
    <button className={btn} onClick={() => {
      update(undefined); accept(false); setSaved(false); select(data.connections[0].id);
    }}>Reload connections</button>
  </section>;
  if (!conn) return <section className={panel}>
    <h2 className={heading}>Directory roles</h2>
    <p>Configure an identity provider before mapping groups.</p>
    <a className="text-cyan-300" href="/dashboard/settings?tab=sso">Open single sign-on settings →</a>
  </section>;
  const rules = draft?.rules ?? conn.rules;
  const version = draft?.version ?? conn.version;
  function change(next: AccessRule[]) {
    update({ version, rules: next });
    accept(false); setSaved(false);
  }
  return <section className={panel}>
    <h2 className={heading}>Directory group mapping</h2>
    <fieldset disabled={busy} className="space-y-4">
      <label className="block">Single sign-on connection
        <select className={field} value={conn.id} disabled={!!draft} onChange={e => { select(e.target.value); setSaved(false); }}>
          {data.connections.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind.toUpperCase()}</option>)}
        </select>
      </label>
      <p>Use exact, case-sensitive group names from the provider. At verified sign-in, the least privileged matching role wins. With rules enabled, a missing or unmatched group list gives viewer access.</p>
      {rules.map((rule, index) => <div key={index} className="grid min-w-0 items-end gap-2 sm:grid-cols-[1fr_9rem_auto]">
        <label>Group {index + 1}<input className={field} maxLength={256} value={rule.group} onChange={e => change(rules.map((r, i) => i === index ? { ...r, group: e.target.value } : r))} /></label>
        <label>Workspace role<select className={field} value={rule.role} onChange={e => change(rules.map((r, i) => i === index ? { ...r, role: e.target.value as Role } : r))}>
          {roles.map(role => <option key={role}>{role}</option>)}
        </select></label>
        <button className={btn} aria-label={"Remove group " + (index + 1)} onClick={() => change(rules.filter((_, i) => i !== index))}>Remove</button>
      </div>)}
      {!rules.length && <p className={muted}>No rules. Saving an empty list disables mapping and leaves current roles in place.</p>}
      <button className={btn} disabled={rules.length >= 100} onClick={() => change([...rules, { group: "", role: "viewer" }])}>Add group</button>
      {draft && <label className="flex items-start gap-2 rounded-lg border border-amber-300/30 p-3">
        <input type="checkbox" checked={accepted} className="mt-1" onChange={e => accept(e.target.checked)} />
        <span>{rules.length ? "I understand mapping replaces custom permissions and can cancel pending ownership transfers. The owner is exempt." : "Disable directory mapping for this connection."}</span>
      </label>}
      <div className={row}>
        <button className={primary} disabled={!draft || !accepted || rules.some(rule => !rule.group.trim())}
          onClick={() => void perform(async () => {
            await request(workspace.id, "governance/directory", { version: draft?.version, connectionId: conn.id, rules });
            await refresh();
            update(undefined); setSaved(true); accept(false);
          }, false)}>Save group mapping</button>
        {draft && <button className={btn} onClick={() => { update(undefined); accept(false); }}>Discard edits</button>}
      </div>
    </fieldset>
    {notice}
    {saved && <p className={success} role="status">Group mapping saved.</p>}
  </section>;
}

type AuditPage = { rows: AuditRow[]; more: boolean };
const filters = { action: "", actor: "", type: "" };
function auditPath(values: typeof filters, cursor?: string) {
  const params = new URLSearchParams(values);
  if (cursor) params.set("before", cursor);
  return "governance/audit?" + params;
}

function csvCell(value: string | null) {
  const content = value ?? "";
  // Quote delimiters and neutralize spreadsheet formulas, including cells
  // with leading whitespace, a BOM, controls or full-width operators.
  const unsafe = /^[\s\p{Cc}\p{Cf}]*[=\-+@]/u.test(content.normalize("NFKC")) || /^[\t\r\n]/.test(content);
  return '"' + (unsafe ? "'" : "") + content.replace(/"/g, '""') + '"';
}

function exportCsv(rows: AuditRow[]) {
  const columns: (keyof AuditRow)[] = ["createdAt", "action", "actorEmail", "actorId", "targetType", "targetId", "id"];
  const lines = rows.map(entry => columns.map(key => csvCell(entry[key])).join(","));
  const blob = new Blob([[columns.join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "workspace-audit-" + new Date().toISOString().slice(0, 10) + ".csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Audit({ workspace }: { workspace: ActiveWorkspace }) {
  const [draft, edit] = useState(filters);
  const [applied, setApplied] = useState(filters);
  const [history, setHistory] = useState<string[]>([]);
  const path = auditPath(applied, history.at(-1));
  const query = useQuery({
    queryKey: ["audit", workspace.id, path],
    queryFn: () => request<AuditPage>(workspace.id, path), retry: false,
  });
  const { busy, notice, perform } = useAction(() => query.refetch({ throwOnError: true }));
  const [progress, setProgress] = useState(0);
  function filter(next: typeof filters) {
    setHistory([]); setApplied(next); edit(next); setProgress(0);
  }
  async function download() {
    const entries: AuditRow[] = [];
    let cursor: string | undefined;
    setProgress(0);
    for (;;) {
      const page = await request<AuditPage>(workspace.id, auditPath(applied, cursor));
      entries.push(...page.rows);
      setProgress(entries.length);
      if (!page.more) break;
      const next = page.rows.at(-1)?.id;
      if (!next || next === cursor) throw new Error("The audit log changed. Refresh and try again.");
      if (entries.length >= 50000) throw new Error("More than 50,000 rows match. Narrow the filters before exporting.");
      cursor = next;
    }
    exportCsv(entries);
  }
  const rows = query.data?.rows ?? [];
  const next = rows.at(-1)?.id;
  return <section className={panel}>
    <div className={row + " justify-between"}>
      <h2 className={heading}>Audit log</h2>
      <div className={row}>
        <button className={btn} disabled={busy || query.isFetching} onClick={() => {
          if (history.length) setHistory([]);
          else void query.refetch();
        }}>Refresh</button>
        <button className={btn} disabled={busy || !rows.length} onClick={() => void perform(download, false)}>
          {busy ? "Exporting " + number(progress) + " rows…" : "Export filtered CSV"}
        </button>
      </div>
    </div>
    <form onSubmit={e => { e.preventDefault(); filter(draft); }}>
      <fieldset disabled={busy} className="grid min-w-0 items-end gap-3 md:grid-cols-3 xl:grid-cols-[1fr_1fr_1fr_auto]">
        {(["action", "actor", "type"] as const).map(key => <label key={key}>
          {{ action: "Action", actor: "Actor email or ID", type: "Target type" }[key]}
          <input className={field} type="search" value={draft[key]} maxLength={120}
            onChange={e => edit({ ...draft, [key]: e.target.value })} />
        </label>)}
        <div className={row}>
          <button className={primary}>Apply filters</button>
          <button className={btn} type="button" onClick={() => filter(filters)}>Clear</button>
        </div>
      </fieldset>
    </form>
    <p className={muted}>CSV includes all pages matching the applied filters, up to 50,000 events. Timestamps in the file use UTC.</p>
    {notice}
    {query.error && <p role="alert">{query.error.message}</p>}
    {query.isLoading && <p role="status">Loading events…</p>}
    {query.data && !rows.length && <p>No events match these filters.</p>}
    <ol className="divide-y divide-white/10">
      {rows.map(entry => <li key={entry.id} className="grid min-w-0 gap-2 break-words py-3 md:grid-cols-[1.1fr_1fr_1fr]">
        <div className="min-w-0"><p className="font-medium text-white">{entry.action}</p>
          <time className={muted} dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></div>
        <div className="min-w-0"><p className={muted}>Actor</p>{entry.actorEmail || entry.actorId || "System"}</div>
        <div className="min-w-0"><p className={muted}>{entry.targetType}</p>
          <code className="break-all text-xs">{entry.targetId || "—"}</code></div>
      </li>)}
    </ol>
    <div className={row + " justify-between"}>
      <button className={btn} disabled={busy || !history.length} onClick={() => setHistory(history.slice(0, -1))}>Previous</button>
      <span className={muted} aria-live="polite">Page {history.length + 1} · {rows.length} events</span>
      <button className={btn} disabled={busy || !query.data?.more || !next}
        onClick={() => { if (next) setHistory([...history, next]); }}>Next</button>
    </div>
  </section>;
}
