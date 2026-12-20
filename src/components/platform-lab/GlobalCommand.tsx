import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
type Hit = {
  id: string;
  kind: string;
  title: string;
  detail?: string;
  href: string;
};
export default function GlobalCommand({
  scope,
  workspaceId,
}: {
  scope: string;
  workspaceId: string;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [settled, setSettled] = useState(""),
    [active, setActive] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null),
    search = useRef<HTMLInputElement>(null),
    heading = useId(),
    resultsId = useId();
  const result = useQuery({
    queryKey: ["platform", scope, "search", settled],
    queryFn: ({ signal }) =>
      fetchJson<{ items: Hit[] }>(
        `/api/platform-workbench/search?q=${encodeURIComponent(settled)}`,
        { signal, headers: { "X-Workspace": workspaceId } },
      ),
    enabled: open,
    staleTime: 15000,
  });
  const items = result.data?.items || [];
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(query);
      setActive(0);
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (!open &&
          document.querySelector(
            'dialog[open], [role="dialog"][aria-modal="true"]',
          ))
      )
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  useEffect(() => {
    const element = dialog.current;
    if (open) {
      element?.showModal();
      search.current?.focus();
    } else element?.close();
  }, [open]);
  const go = (item?: Hit) => {
    if (item) {
      setOpen(false);
      window.location.assign(item.href);
    }
  };
  return (
    <>
      <button
        type="button"
        data-tour="Search"
        aria-label="Search workspace"
        onClick={() => setOpen(true)}
        className="ti-search inline-flex min-h-9 max-w-full items-center gap-2 rounded-md border border-white/10 bg-[var(--workspace-panel)] px-3 py-1.5 text-sm text-slate-300 hover:border-white/25 hover:text-white"
      >
        <svg
          aria-hidden="true"
          className="size-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <circle cx="10" cy="10" r="7" />
          <path d="m15 15 6 6" />
        </svg>
        <span className="hidden sm:inline">Search workspace</span>
        <kbd className="hidden rounded border border-white/15 px-1.5 py-0.5 font-mono text-[11px] text-slate-400 sm:inline">
          ⌘ / Ctrl K
        </kbd>
      </button>
      <dialog
        ref={dialog}
        onCancel={() => setOpen(false)}
        aria-labelledby={heading}
        className="m-auto max-h-[82dvh] w-[calc(100%_-_24px)] max-w-[760px] overflow-hidden rounded-2xl border border-white/15 bg-[var(--workspace-panel)] p-0 text-slate-200 shadow-2xl backdrop:bg-black/75"
      >
        <header className="flex items-center justify-between gap-4 border-b border-white/10 px-5 py-4">
          <h2 id={heading} className="text-sm font-semibold text-white">
            Search workspace
          </h2>
          <button
            className="text-xs text-slate-400 hover:text-white"
            onClick={() => setOpen(false)}
          >
            Close search
          </button>
        </header>
        <div className="p-4">
          <label htmlFor={`${heading}-input`} className="sr-only">
            Search query
          </label>
          <input
            ref={search}
            id={`${heading}-input`}
            value={query}
            autoComplete="off"
            placeholder="Name, case ID, run ID, device, documentation…"
            className="w-full rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-sm outline-none focus:border-cyan-300/50"
            role="combobox"
            aria-expanded={true}
            aria-controls={resultsId}
            aria-activedescendant={
              items[active] ? `${resultsId}-${active}` : undefined
            }
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((value) => Math.min(value + 1, items.length - 1));
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((value) => Math.max(0, value - 1));
              }
              if (event.key === "Enter") {
                event.preventDefault();
                go(items[active]);
              }
            }}
          />
        </div>
        <div
          role="listbox"
          id={resultsId}
          aria-label="Workspace search results"
          className="max-h-[55dvh] space-y-1 overflow-y-auto px-3 pb-4"
        >
          {result.isFetching && (
            <p role="status" className="px-3 py-3 text-xs text-slate-500">
              Searching…
            </p>
          )}
          {result.error && (
            <p role="alert" className="px-3 py-3 text-xs text-rose-300">
              {result.error.message}
            </p>
          )}
          {!result.isFetching && !items.length && (
            <p className="px-3 py-6 text-sm text-slate-500">
              No matching items. Try a name or run ID.
            </p>
          )}
          {items.map((item, index) => (
            <button
              role="option"
              aria-selected={index === active}
              id={`${resultsId}-${index}`}
              key={`${item.kind}:${item.id}`}
              type="button"
              onMouseEnter={() => setActive(index)}
              onClick={() => go(item)}
              className={`block w-full rounded-xl px-4 py-3 text-left ${index === active ? "bg-cyan-300/10 ring-1 ring-inset ring-cyan-300/20" : "hover:bg-white/5"}`}
            >
              <span className="text-[10px] uppercase tracking-wider text-cyan-300/70">
                {item.kind}
              </span>
              <span className="mt-1 block break-words text-sm text-slate-200">
                {item.title}
              </span>
              {item.detail && (
                <span className="mt-1 block break-all text-xs text-slate-500">
                  {item.detail}
                </span>
              )}
            </button>
          ))}
        </div>
        <footer className="border-t border-white/10 px-5 py-3 text-[10px] text-slate-600">
          ↑ ↓ Select · Enter Open · Esc Close · Results stay scoped to this
          workspace.
        </footer>
      </dialog>
    </>
  );
}
