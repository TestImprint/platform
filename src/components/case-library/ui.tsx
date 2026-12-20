import { useEffect, useRef, type ReactNode } from "react";
import type { LibraryCase, CaseFolder } from "@/lib/case-library";

export const button = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 font-medium text-slate-200 hover:border-cyan-400/40 hover:bg-white/10 disabled:pointer-events-none disabled:opacity-50";
export const primary = "inline-flex items-center justify-center rounded-lg bg-cyan-400 px-4 py-2 font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-50";
export const field = "min-w-0 max-w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-400";
export const caption = "block text-xs font-semibold text-slate-400";
export const priorities = ["critical", "high", "medium", "low"];
export const statuses = ["draft", "active", "archived"];
export const automation = ["Not automated", "To be automated", "Automated"];
export const pin = ({ id, revision }: LibraryCase) => ({ id, revision });
export const versionOf = ({ id, version }: { id: string; version: number }) => ({ id, version });
export type Submit = (body: object, path?: string) => Promise<boolean>;

export function Options({ items }: { items: string[] }) {
  return items.map(item => <option key={item} value={item}>{item[0]?.toUpperCase() + item.slice(1)}</option>);
}

export function folderPaths(folders: CaseFolder[]) {
  const byId = new Map(folders.map(f => [f.id, f]));
  return folders.map(folder => {
    const path = [folder];
    const seen = new Set([folder.id]);
    let parent = folder.parentId;
    while (parent && !seen.has(parent)) {
      const node = byId.get(parent);
      if (!node) break;
      seen.add(parent);
      path.unshift(node);
      parent = node.parentId;
    }
    return { ...folder, path, label: path.map(f => f.name).join(" / ") };
  }).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}
export type Folders = ReturnType<typeof folderPaths>;

export function Modal({ title, close, children, busy, error }: {
  title: string; close: () => void; children: ReactNode; busy: boolean; error: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    className="m-auto max-h-[90dvh] w-[min(32rem,94vw)] overflow-y-auto rounded-2xl border border-white/10 bg-slate-950 p-5 text-sm text-slate-200 shadow-xl backdrop:bg-black/60">
    <header className="mb-4 flex items-center justify-between">
      <h2 className="font-display text-lg font-semibold text-white">{title}</h2>
      <button type="button" aria-label="Close dialog" className={button} disabled={busy} onClick={close}>×</button>
    </header>
    <fieldset disabled={busy}>{children}</fieldset>
    {error && <p role="alert" className="mt-3 text-rose-400">{error}</p>}
  </dialog>;
}
