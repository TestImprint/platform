import { useEffect, useRef, useState } from "react";
import type { SyncAction, SyncItem, SyncPreview, SyncRow } from "@/lib/sync";
import { field, hint, primary, secondary } from "../qase/shared";

type Direction = SyncAction["direction"];
type Selection = Map<string, Direction>;
const labels = { pull: "Pull", push: "Push", conflict: "Conflict", same: "In sync", blocked: "Blocked", missing: "Missing" };

function allowed(row: SyncRow, direction: Direction) {
  if (row.state !== "pull" && row.state !== "push" && row.state !== "conflict") return false;
  return direction === "pull" ? !!row.remote && !row.pullBlocked : !!row.local && !row.pushBlocked;
}

function includeParents(rows: Map<string, SyncRow>, selected: Selection) {
  const complete = new Map(selected);
  // Map iteration also visits new entries, so nested parent suites are included once.
  for (const [key, direction] of complete) {
    for (const parent of rows.get(key)?.dependsOn ?? []) {
      if (!complete.has(parent) && rows.get(parent)?.state === direction) complete.set(parent, direction);
    }
  }
  return complete;
}

function ItemVersion({ item, source, parents }: { item: SyncItem | null; source: string; parents: Map<string, string> }) {
  return (
    <div className="min-w-0 space-y-1 rounded-lg bg-black/20 p-3 text-xs leading-5 text-slate-300">
      <p className="font-semibold text-cyan-200">{source}</p>
      {item ? (
        <>
          <p className="font-medium text-white">{item.title}</p>
          <p>Parent suite · {item.parentId ? parents.get(item.parentId) || item.parentId : "None"}</p>
          {item.file && <p>{item.file}</p>}
          {item.description && <p className="whitespace-pre-wrap">{item.description}</p>}
          {item.kind === "case" && <p className="capitalize">{[item.status, item.priority && item.priority + " priority", ...item.tags ?? []].filter(Boolean).join(" · ")}</p>}
          {item.steps?.length ? (
            <ol className="list-decimal space-y-1 pl-4">
              {item.steps.map((step, index) => <li key={index}>{step.instruction}{step.expectedResult && <p className="text-slate-400">Expected · {step.expectedResult}</p>}</li>)}
            </ol>
          ) : null}
        </>
      ) : <p>No matching item</p>}
    </div>
  );
}

type RowProps = {
  row: SyncRow;
  source: string;
  localParents: Map<string, string>;
  remoteParents: Map<string, string>;
  direction?: Direction;
  required: boolean;
  choose?: (direction: Direction) => void;
};

function ChangeRow({ row, source, localParents, remoteParents, direction, required, choose }: RowProps) {
  const [open, setOpen] = useState(false);
  const title = row.local?.title || row.remote?.title;
  const parent = row.local?.parentId ? localParents.get(row.local.parentId)
    : row.remote?.parentId ? remoteParents.get(row.remote.parentId) : undefined;
  const conflict = row.state === "conflict";
  const muted = !allowed(row, "pull") && !allowed(row, "push");
  const info = [row.reason, row.pullBlocked, row.pushBlocked].filter(Boolean);
  return (
    <li className={"min-w-0 p-3 sm:p-4 " + (direction ? "bg-cyan-300/[0.045]" : "")}>
      <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
        <div className="min-w-0 flex-[1_1_17rem]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="font-medium text-slate-400 capitalize">{row.kind}</span>
            <span className={conflict || row.state === "blocked" ? "text-amber-200" : muted ? "text-slate-400" : "text-cyan-200"}>
              {required ? "Required parent" : !choose && direction ? labels[direction] : row.state === "pull" || row.state === "push"
                ? (row.local && row.remote ? "Suggested " : "New · ") + labels[row.state] : labels[row.state]}
            </span>
            {row.local && row.remote && direction && <span className="text-amber-200">Replaces {direction === "pull" ? "TestImprint" : source} version</span>}
          </div>
          <p className="mt-1 text-sm font-semibold text-white">{title}</p>
          {(parent || row.remote?.file) && <p className={hint}>{[parent, row.remote?.file].filter(Boolean).join(" · ")}</p>}
          {row.local && row.remote && row.remote.title !== title && <p className={hint}>{source} · {row.remote.title}</p>}
          {row.changes.length > 0 && <p className={hint}>Changes · {row.changes.map(name => name === "parentId" ? "parent suite" : name).join(", ")}</p>}
        </div>
        {choose && !muted && (
          <div className="flex shrink-0 gap-2">
            {(["pull", "push"] as const).map(option => allowed(row, option) && (
              <button key={option} type="button" disabled={required} aria-pressed={direction === option} aria-label={labels[option] + " " + title}
                className={"min-h-9 rounded-lg border px-3 text-sm! font-medium! disabled:cursor-not-allowed " +
                  (direction === option ? "border-cyan-200 bg-cyan-200 text-slate-950" : "border-white/15 text-slate-200 hover:bg-white/10")}
                onClick={() => choose(option)}>
                <span aria-hidden="true">{option === "pull" ? "↓" : "↑"}</span> {labels[option]}
              </button>
            ))}
          </div>
        )}
      </div>
      {Array.from(new Set(info)).map(message => <p className="mt-1 text-xs leading-5 text-amber-200" key={message}>{message}</p>)}
      <details className="mt-1" onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="w-fit cursor-pointer text-xs leading-6 text-slate-300 hover:text-white">Compare details</summary>
        {open && <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <ItemVersion item={row.local} source="TestImprint" parents={localParents} />
          <ItemVersion item={row.remote} source={source} parents={remoteParents} />
        </div>}
      </details>
    </li>
  );
}

export function Notices({ messages, errors = false }: { messages: string[]; errors?: boolean }) {
  if (messages.length === 0) return null;
  return (
    <ul role={errors ? "alert" : undefined} className={"max-h-28 list-disc space-y-1 overflow-auto rounded-lg bg-white/5 py-2 pr-3 pl-7 text-xs leading-5 " + (errors ? "text-rose-300" : "text-amber-200")}>
      {messages.map((message, index) => <li key={index}>{message}</li>)}
    </ul>
  );
}

type Props = {
  preview: SyncPreview;
  source: string;
  qase: boolean;
  busy: boolean;
  onBack: () => void;
  onApply: (actions: SyncAction[]) => void;
};

const textButton = "rounded text-xs! font-medium! text-cyan-200 hover:underline disabled:text-slate-500 disabled:no-underline";

export default function SyncChanges({ preview, source, qase, busy, onBack, onApply }: Props) {
  const [selected, setSelected] = useState<Selection>(new Map());
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [review]);
  const { rows } = preview;
  const byKey = new Map(rows.map(row => [row.key, row]));
  const localParents = new Map<string, string>();
  const remoteParents = new Map<string, string>();
  for (const row of rows) {
    if (row.kind !== "suite") continue;
    if (row.local) localParents.set(row.local.id, row.local.title);
    if (row.remote) remoteParents.set(row.remote.id, row.remote.title);
  }
  const complete = includeParents(byKey, selected);
  const chosen = rows.filter(row => complete.has(row.key));
  const pulls = chosen.filter(row => complete.get(row.key) === "pull").length;
  const pushes = chosen.length - pulls;
  const overwrites = chosen.filter(row => row.local && row.remote).length;
  const dependencies = chosen.length - selected.size;
  const limit = qase && pushes > 50;
  const term = search.toLowerCase().trim();
  const visible = review ? chosen : rows.filter(row => {
    if (filter === "selected" ? !complete.has(row.key) : filter !== "all" && filter !== row.state) return false;
    return !term || [row.local?.title, row.remote?.title, row.remote?.file, row.kind].some(value => value?.toLowerCase().includes(term));
  });

  function bulk(direction: Direction) {
    const next = new Map(selected);
    for (const row of visible) {
      if (row.state === direction && !next.has(row.key) && allowed(row, direction)) next.set(row.key, direction);
    }
    setSelected(next);
  }

  function toggle(key: string, direction: Direction) {
    const next = new Map(selected);
    if (next.get(key) === direction) next.delete(key);
    else next.set(key, direction);
    setSelected(next);
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div>
        <h3 tabIndex={-1} ref={heading} className="font-display text-lg font-semibold text-white outline-none">{review ? "Review changes" : "Choose changes"} · {source}</h3>
        <p className="mt-1 text-sm leading-5 text-slate-300">{review
          ? "Only the items below will sync. Review each destination before applying."
          : "Pull into TestImprint or push to " + (qase ? "Qase" : "downloadable files") + ". Choose a direction for each conflict or leave it out."}</p>
      </div>
      <Notices messages={preview.warnings} />
      {!review && <div className="space-y-2">
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <input type="search" aria-label="Search changes" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search changes" className={field} />
          <select aria-label="Filter changes" className={field} value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="all">All ({rows.length})</option>
            <option value="selected">Selected ({chosen.length})</option>
            {Object.entries(labels).map(([key, name]) => (
              <option key={key} value={key}>{name} ({rows.filter(row => row.state === key).length})</option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1">
          {(["pull", "push"] as const).map(direction => <button key={direction} type="button" className={textButton}
            disabled={!visible.some(row => row.state === direction && !complete.has(row.key) && allowed(row, direction))}
            onClick={() => bulk(direction)}>Select visible {direction === "pull" ? "pulls" : "pushes"}</button>)}
          <button type="button" className={textButton} disabled={!chosen.length} onClick={() => setSelected(new Map())}>Clear all</button>
        </div>
      </div>}
      <ul key={review ? "review" : "choose"} aria-label={review ? "Selected changes" : "Sync preview"}
        className="min-h-32 flex-1 divide-y divide-white/10 overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-black/10">
        {visible.map(row => <ChangeRow key={row.key} row={row} source={source} localParents={localParents} remoteParents={remoteParents}
          required={complete.has(row.key) && !selected.has(row.key)} direction={complete.get(row.key)}
          choose={review ? undefined : direction => toggle(row.key, direction)} />)}
        {!visible.length && <li className="p-6 text-center text-sm text-slate-400">{rows.length ? "No items match these filters." : "There are no cases or suites to sync."}</li>}
      </ul>
      <div aria-live="polite" className="text-sm text-slate-300">
        <p>{pulls} to TestImprint · {pushes} to {qase ? "Qase" : "files"}{dependencies > 0 && " · " + dependencies + " required parent" + (dependencies === 1 ? "" : "s") + " included"}</p>
        {limit && <p className="text-amber-200">Select up to 50 writes to Qase per sync, including required suites.</p>}
      </div>
      {review && overwrites > 0 && (
        <label className="flex items-start gap-2 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-sm text-amber-100">
          <input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="mt-1 accent-amber-200" />
          Replace {overwrites} existing {overwrites === 1 ? "item" : "items"} with the selected versions
        </label>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" disabled={busy} className={secondary} onClick={() => {
          if (review) { setReview(false); setConfirmed(false); }
          else onBack();
        }}>Back</button>
        <button type="button" className={primary} disabled={!chosen.length || limit || busy || (review && overwrites > 0 && !confirmed)}
          onClick={() => review ? onApply(Array.from(selected, ([key, direction]) => ({ key, direction }))) : setReview(true)}>
          {busy ? "Applying…" : review ? "Apply changes" : "Review changes"}
        </button>
      </div>
    </div>
  );
}
