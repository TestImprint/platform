import { useState } from "react";
import { columnNames, type CaseFolder, type Column, type Filter, type Library, type LibraryCase, type SharedStep } from "@/lib/case-library";
import { automation, button, caption, field, Modal, Options, pin, primary, priorities, statuses, versionOf, type Folders, type Submit } from "./ui";

type Actions =
  | { kind: "folder"; folder?: CaseFolder }
  | { kind: "edit" | "shared"; rows: LibraryCase[] }
  | { kind: "view" | "fields" | "columns" };
export type Open = (action: Actions) => void;

const splitList = (raw: string) => raw.split(",").map(v => v.trim()).filter(Boolean);
const control = field + " mt-1 block w-full";
const label = "text-xs font-medium text-slate-300";

function EditCases({ data, rows, folders, submit }: { data: Library; rows: LibraryCase[]; folders: Folders; submit: Submit }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const one = rows.length === 1 ? rows[0] : null;
  return <form className="space-y-4" onSubmit={e => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const patch: Record<string, unknown> = {};
    for (const [key, value] of form) {
      if (typeof value !== "string" || !value.trim()) continue;
      if (key === "addTags" || key === "removeTags") patch[key] = splitList(value);
      else patch[key] = value === "none" ? null : value;
    }
    if (Object.keys(values).length) patch.fields = values;
    void submit({ op: "edit", cases: rows.map(pin), patch });
  }}>
    {one && <p className="font-semibold text-white">{one.title}</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      {([["priority", "Priority", priorities], ["status", "Status", statuses], ["automationStatus", "Automation", automation]] as const).map(([key, name, items]) =>
        <label key={key} className={label}>{name}
          <select name={key} className={control}>
            <option value="">{one?.[key] || "No change"}</option><Options items={items} />
          </select>
        </label>)}
      <label className={label}>Assignee
        <select name="assigneeId" className={control}>
          <option value="">{data.members.find(m => m.id === one?.assigneeId)?.name || "No change"}</option>
          <option value="none">Unassign</option>
          {data.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>
      <label className={label + " sm:col-span-2"}>Folder
        <select name="suiteId" className={control}>
          <option value="">{folders.find(f => f.id === one?.suiteId)?.label || "No change"}</option>
          <option value="none">Unfiled</option>
          {folders.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
      </label>
      <label className={label}>Add tags<input name="addTags" className={control} placeholder="smoke, api" /></label>
      <label className={label}>Remove tags<input name="removeTags" className={control} placeholder="Separate with commas" /></label>
    </div>
    {data.fields.map(f => {
      const props = {
        className: control, value: values[f.id] ?? one?.fields[f.id] ?? "",
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
          const next = { ...values };
          if (!one && !e.target.value) delete next[f.id];
          else next[f.id] = e.target.value;
          setValues(next);
        },
      };
      return <label key={f.id} className={label + " block"}>{f.name}{f.required ? " (required)" : ""}
        {f.options.length ?
          <select {...props}>
            <option value="" disabled={!!one && f.required}>{one ? f.required ? "Choose…" : "No value" : "No change"}</option>
            {f.options.map(v => <option key={v}>{v}</option>)}
          </select> : <input {...props} maxLength={500} placeholder={one ? "Enter value" : "No change"} />}
      </label>;
    })}
    <p className="text-xs text-slate-400">Only changed fields apply to the selection. Changes to a reviewed definition require another review.</p>
    <button className={primary} type="submit">Update {rows.length} {one ? "case" : "cases"}</button>
  </form>;
}

function SharedEditor({ rows, data, submit }: { rows: LibraryCase[]; data: Library; submit: Submit }) {
  const [step, setStep] = useState<SharedStep>();
  const count = step?.links.length ?? 0;
  const cases = new Map(data.cases.map(r => [r.id, r.title]));
  const attachCount = rows.filter(r => !step?.links.some(s => s.caseId === r.id)).length;
  return <div className="space-y-4">
    <label className={label}>Reusable step
      <select value={step?.id ?? ""} className={control} onChange={e => setStep(data.shared.find(item => item.id === e.target.value))}>
        <option value="">Create a shared step</option>
        {data.shared.map(s => <option key={s.id} value={s.id}>{s.name} ({s.links.length})</option>)}
      </select>
    </label>
    {step && <div className="space-y-2 rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3">
      <p className="text-xs text-slate-300">{count} linked · Version {step.version}</p>
      {count > 0 && <details className="text-xs"><summary className="cursor-pointer">Linked cases</summary>
        <ul className="mt-1 max-h-36 space-y-1 overflow-y-auto">
          {step.links.map(s => <li key={s.caseId} className="flex justify-between gap-2">
            <span className="truncate">{cases.get(s.caseId)}</span>
            <button type="button" className="text-cyan-300" onClick={() => void submit({ op: "detach", ...versionOf(step), caseId: s.caseId })}>Detach</button>
          </li>)}
        </ul></details>}
      {attachCount > 0 ? <button type="button" className={primary} onClick={() => void submit({ op: "attach", ...versionOf(step), cases: rows.map(pin) })}>
        Append to {attachCount} {attachCount === 1 ? "case" : "cases"}
      </button> : <p className="text-xs text-slate-400">{rows.length ? "Already linked to this selection." : "Select cases in the library to append this step."}</p>}
    </div>}
    <form key={step?.id ?? "new"} className="space-y-3" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const op = step ? { op: "editShared", ...versionOf(step) } : { op: "newShared" };
      void submit({ ...op, ...Object.fromEntries(form) });
    }}>
      <label className={label + " block"}>Name<input name="name" required maxLength={100} defaultValue={step?.name} className={control} /></label>
      <label className={label + " block"}>Instruction<textarea name="instruction" required maxLength={5000} defaultValue={step?.instruction} className={control} /></label>
      <label className={label + " block"}>Expected result<textarea name="expectedResult" maxLength={5000} defaultValue={step?.expectedResult ?? ""} className={control} /></label>
      {count > 0 && <p className="text-xs text-slate-400">Saving revises every linked case. Detach a case to keep its local copy.</p>}
      <div className="flex justify-between gap-2">
        <button type="submit" className={step ? button : primary}>{step ? (count ? "Update step and " + count + " linked" : "Save changes") : "Create step"}</button>
        {step && !count && <button className="text-rose-400" type="button" onClick={() => {
          if (window.confirm("Delete this unused shared step?")) void submit({ op: "removeShared", ...versionOf(step) });
        }}>Delete</button>}
      </div>
    </form>
  </div>;
}

const titles = { folder: "New folder", edit: "Edit cases", fields: "Custom fields", shared: "Shared steps", view: "Save view", columns: "Table columns" };

export function LibraryActions({ action, close, submit, data, filter, folders, update, busy, error, editable }: {
  action: Actions; close: () => void; submit: Submit; data: Library; filter: Filter; folders: Folders;
  update: (patch: Partial<Filter>) => void; busy: boolean; error: string; editable: boolean;
}) {
  const folder = action.kind === "folder" && action.folder || undefined;
  return <Modal title={folder ? "Edit folder" : titles[action.kind]} close={close} busy={busy} error={error}>
    {action.kind === "edit" && <EditCases data={data} rows={action.rows} folders={folders} submit={submit} />}
    {action.kind === "shared" && <SharedEditor rows={action.rows} data={data} submit={submit} />}
    {action.kind === "folder" && <form className="space-y-4" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void submit({ id: folder?.id, name: form.get("name"), parentId: form.get("parent") || null }, "folders");
    }}>
      <label className={label + " block"}>Folder name<input name="name" required className={control} defaultValue={folder?.name} maxLength={100} /></label>
      <label className={label + " block"}>Parent folder
        <select name="parent" className={control} defaultValue={folder ? folder.parentId ?? "" : filter.folder}>
          <option value="">Top level</option>
          {folders.filter(f => !f.path.some(p => p.id === folder?.id)).map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
      </label>
      <p className="text-xs text-slate-400">Folders are shared with Suites.</p>
      <button type="submit" className={primary}>{folder ? "Save folder" : "Create folder"}</button>
    </form>}
    {action.kind === "fields" && <div className="space-y-4">
      {data.fields.map(f => <label key={f.id} className="flex items-center gap-2">
        <span className="flex-1">{f.name}<span className={caption}>{f.options.join(", ") || "Text"}</span></span>
        <input type="checkbox" checked={f.required} onChange={() => void submit({ op: "setRequired", ...versionOf(f), required: !f.required })} /> Required
      </label>)}
      <p className="text-xs text-slate-400">Required fields must be filled before review. Schema changes reset existing approvals across this workspace.</p>
      <form className="space-y-3 border-t border-white/10 pt-3" onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void submit({ op: "createField", name: form.get("name"), options: splitList(String(form.get("options"))), required: form.has("required") });
      }}>
        <label className={label + " block"}>Field name<input name="name" required className={control} maxLength={100} /></label>
        <label className={label + " block"}>Dropdown choices<input name="options" className={control} placeholder="Web, Mobile, Desktop" /></label>
        <p className="text-xs text-slate-400">Separate choices with commas or leave blank for free text.</p>
        <label className="block"><input name="required" type="checkbox" /> Required</label>
        <button className={primary} type="submit">Create field</button>
      </form>
    </div>}
    {action.kind === "view" && <form className="space-y-4" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void submit({ name: form.get("name"), shared: form.has("shared"), filter }, "views");
    }}>
      <p className="text-slate-400">Save the current folder, filters, columns and sort order.</p>
      <label className={label + " block"}>View name<input name="name" required maxLength={100} className={control} /></label>
      {editable && <label className="block"><input name="shared" type="checkbox" /> Share with this workspace</label>}
      <button type="submit" className={primary}>Save view</button>
      {data.views.filter(v => v.mine).map(v => <div key={v.id} className="flex justify-between gap-3">
        <span>{v.name} · {v.shared ? "Shared" : "Private"}</span>
        <button type="button" className="text-rose-400" onClick={() => {
          if (window.confirm("Remove this saved view?")) void submit({}, "views/" + v.id);
        }}>Remove</button>
      </div>)}
    </form>}
    {action.kind === "columns" && <div className="grid grid-cols-2 gap-3">
      {(Object.keys(columnNames) as Column[]).map(key => <label key={key}>
        <input type="checkbox" checked={filter.columns.includes(key)} onChange={e => update({
          columns: e.target.checked ? [...filter.columns, key] : filter.columns.filter(k => k !== key),
        })} /> {columnNames[key]}
      </label>)}
      <button type="button" className={primary} onClick={close}>Done</button>
    </div>}
  </Modal>;
}
