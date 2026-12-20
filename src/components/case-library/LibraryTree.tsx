import { useState, type DragEvent } from "react";
import { healthNames, type Filter, type Library } from "@/lib/case-library";
import { button, field, pin, type Folders, type Submit } from "./ui";
import type { Open } from "./LibraryActions";

export const dragCase = "application/x-testimprint-case";
const dragFolder = "application/x-testimprint-folder";

export function LibraryTree({ folders, data, selection, filter, update, open, submit, organize, editable }: {
  folders: Folders; data: Library; selection: Set<string>; filter: Filter; update: (patch: Partial<Filter>) => void;
  open: Open; submit: Submit; organize: boolean; editable: boolean;
}) {
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [over, setOver] = useState<string>();
  const counts = new Map<string, number>();
  const parents = new Set(folders.map(item => item.parentId));
  const pathById = new Map(folders.map(item => [item.id, item.path]));
  for (const row of data.cases) {
    const path = row.suiteId && pathById.get(row.suiteId);
    if (!path) counts.set("none", (counts.get("none") ?? 0) + 1);
    else path.forEach(folder => counts.set(folder.id, (counts.get(folder.id) ?? 0) + 1));
  }
  const style = (active: boolean) => "flex min-w-0 items-center gap-2 rounded-md pr-2 text-left " +
    (active ? "bg-cyan-500/10 text-cyan-300" : "text-slate-300 hover:bg-white/5");
  function drop(e: DragEvent, id: string) {
    e.preventDefault();
    setOver(undefined);
    const folder = folders.find(f => f.id === e.dataTransfer.getData(dragFolder));
    if (folder && organize && id !== "none" && id !== folder.id) {
      void submit({ id: folder.id, name: folder.name, parentId: id || null }, "folders");
      return;
    }
    const caseId = e.dataTransfer.getData(dragCase);
    if (!caseId || !editable || !id) return;
    const rows = data.cases.filter(row => selection.has(caseId) ? selection.has(row.id) : row.id === caseId);
    if (rows.length) void submit({ op: "edit", cases: rows.map(pin), patch: { suiteId: id === "none" ? null : id } });
  }
  function dropZone(id: string) {
    return {
      onDrop: (e: DragEvent) => drop(e, id),
      onDragOver(e: DragEvent) {
        if ((id && e.dataTransfer.types.includes(dragCase)) || (id !== "none" && e.dataTransfer.types.includes(dragFolder))) {
          e.preventDefault();
          setOver(id);
        }
      },
      onDragLeave() { setOver(undefined); },
      className: style(filter.folder === id) + (over === id ? " ring-1 ring-cyan-400" : ""),
    };
  }
  const heading = "mb-2 text-[11px] font-bold uppercase tracking-widest text-slate-400";
  return <aside className="min-w-0 space-y-5 rounded-xl border border-white/10 p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2 lg:hidden">
      <select className={field + " flex-1"} aria-label="Filter by folder" value={filter.folder} onChange={e => update({ folder: e.target.value })}>
        <option value="">All cases ({data.cases.length})</option>
        <option value="none">Unfiled ({counts.get("none") ?? 0})</option>
        {folders.map(f => <option key={f.id} value={f.id}>{f.label} ({counts.get(f.id) ?? 0})</option>)}
      </select>
      {organize && <button className={button} onClick={() => open({ kind: "folder" })}>New folder</button>}
      {organize && pathById.has(filter.folder) && <button className={button} onClick={() => open({ kind: "folder", folder: folders.find(f => f.id === filter.folder) })}>Edit folder</button>}
    </div>
    <div className="hidden lg:block">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11px] font-bold uppercase tracking-widest text-slate-400">Folders</h2>
        {organize && <button aria-label="New folder" title="New folder" className="rounded px-2 text-lg text-cyan-300 hover:bg-white/10" onClick={() => open({ kind: "folder" })}>+</button>}
      </div>
      <div className="max-h-[48vh] space-y-0.5 overflow-y-auto pr-1">
        {["", "none"].map(id => <div key={id} {...dropZone(id)}>
          <button className="flex flex-1 justify-between py-2 pl-2" onClick={() => update({ folder: id })}>
            {id ? "Unfiled" : "All cases"} <span className="tabular-nums">{id ? counts.get(id) ?? 0 : data.cases.length}</span>
          </button>
        </div>)}
        {folders.filter(f => !f.path.slice(0, -1).some(node => collapsed.has(node.id))).map(f => <div key={f.id}
          {...dropZone(f.id)} style={{ paddingLeft: Math.min(5, f.path.length - 1) * 10 }}
          draggable={organize} onDragStart={e => e.dataTransfer.setData(dragFolder, f.id)}>
          {parents.has(f.id) ? <button className="w-4 shrink-0" aria-label={"Toggle " + f.name} aria-expanded={!collapsed.has(f.id)}
            onClick={() => {
              const next = new Set(collapsed);
              if (next.has(f.id)) next.delete(f.id); else next.add(f.id);
              setCollapsed(next);
            }}>{collapsed.has(f.id) ? "▸" : "▾"}</button> :
            <svg viewBox="0 0 20 20" aria-hidden className="h-4 w-4 shrink-0 text-slate-400" stroke="currentColor" strokeWidth="1.5" fill="none">
              <path d="M2.5 5a1 1 0 0 1 1-1H8l2 2h6.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" />
            </svg>}
          <button title={f.label} className="flex min-w-0 flex-1 items-center justify-between gap-1 py-2 text-left" onClick={() => update({ folder: f.id })}>
            <span className="truncate">{f.name}</span><span className="tabular-nums">{counts.get(f.id) ?? 0}</span>
          </button>
          {organize && filter.folder === f.id && <button aria-label={"Edit folder " + f.name} className="text-sm" onClick={() => open({ kind: "folder", folder: f })}>···</button>}
        </div>)}
      </div>
      {editable && folders.length > 0 && <p className="mt-2 text-[11px] leading-4 text-slate-400">Drag a case here or use Edit selected to move it.</p>}
    </div>
    <div className="hidden border-t border-white/10 pt-4 lg:block">
      <h2 className={heading}>Case health</h2>
      {Object.entries(healthNames).map(([key, name]) => {
        const count = data.cases.filter(row => row.health.some(h => h === key)).length;
        return <button key={key} className={style(filter.health === key) + " w-full justify-between py-2 pl-2"}
          onClick={() => update({ health: filter.health === key ? "" : key })}>
          {name}<span className={count ? "tabular-nums text-amber-400" : "text-slate-500"}>{count}</span>
        </button>;
      })}
    </div>
  </aside>;
}
