import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import WorkspacePage from "./WorkspacePage";
import { Glyph } from "./run-history/presentation";
import OwnershipDialog, { type OwnershipWorkspace } from "./settings/OwnershipDialog";

type Results = {
  workspaces: OwnershipWorkspace[];
  page: number;
  total: number;
  pageSize: number;
};

const button =
  "min-h-10 rounded-lg border border-white/15 px-3 py-2 text-sm! font-medium! hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-45";

export default function AdminWorkspaces({ userId }: { userId: string }) {
  const client = useQueryClient();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<OwnershipWorkspace | null>(null);
  const [message, setMessage] = useState("");
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["admin-workspaces", userId, query, page],
    queryFn: ({ signal }) =>
      fetchJson<Results>(`/api/admin/workspaces?q=${encodeURIComponent(query)}&page=${page}`, {
        signal,
        cache: "no-store",
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  function close(saved: boolean) {
    setSelected(null);
    if (!saved) return;
    setMessage(`Ownership recovered for ${selected?.name}.`);
    void client.invalidateQueries({ queryKey: ["workspaces"] });
    void refetch();
  }

  return (
    <WorkspacePage title="Workspaces" guide="workspaces" guideLabel="Workspace guide">
      <section className="work-panel mb-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="work-heading">Ownership recovery</h2>
          <p className="mt-1 text-sm text-slate-400">
            Choose an existing admin to take over. The audit log records your reason.
          </p>
        </div>
        <form
          role="search"
          className="flex flex-wrap gap-2 w-full max-w-md"
          onSubmit={(event) => {
            event.preventDefault();
            const term = String(new FormData(event.currentTarget).get("search")).trim();
            setMessage("");
            if (term === query && page === 1) void refetch();
            setQuery(term);
            setPage(1);
          }}
        >
          <label className="work-field work-search flex-1">
            <Glyph name="search" />
            <input
              type="search"
              name="search"
              maxLength={120}
              aria-label="Search workspaces"
              placeholder="Search by workspace name or slug"
            />
          </label>
          <button type="submit" className="work-control work-primary">
            Search
          </button>
        </form>
      </section>
      {message && (
        <p role="status" className="mb-4 break-words text-sm text-emerald-300">
          {message}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-rose-300">
          {error.message}
        </p>
      ) : !data ? (
        <p role="status" className="text-sm text-slate-400">
          Loading workspaces…
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-white/10 bg-[var(--workspace-panel)]">
          <div
            aria-hidden="true"
            className="hidden grid-cols-[1fr_1fr_12rem] gap-4 border-b border-white/10 bg-black/10 px-5 py-3 text-xs font-medium text-slate-400 md:grid"
          >
            <span>Workspace</span>
            <span>Current owner</span>
            <span className="text-right">Ownership</span>
          </div>
          <ul aria-label="Workspaces" className="divide-y divide-white/[0.08]">
            {data.workspaces.map((workspace) => {
              const admins = workspace.admins.filter((admin) => admin.userId !== userId);
              const own = workspace.ownerId === userId;
              return (
                <li
                  key={workspace.id}
                  className="grid items-center gap-3 p-4 sm:px-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_12rem] md:gap-4"
                >
                  <div>
                    <h2 className="break-words text-sm font-semibold text-white">{workspace.name}</h2>
                    <p className="mt-1 break-all font-mono text-xs text-slate-400">{workspace.slug}</p>
                  </div>
                  <p className="break-all text-sm text-slate-300">
                    <span className="block text-xs text-slate-400 md:sr-only">Current owner</span>
                    {workspace.ownerEmail}
                  </p>
                  <div className="md:text-right">
                    {own || !admins.length ? (
                      <p className="text-xs leading-5 text-slate-400">
                        {own ? "You own this workspace. Use Settings → Team." : "No eligible admin"}
                      </p>
                    ) : (
                      <button
                        type="button"
                        disabled={isFetching}
                        className={button + " text-cyan-200"}
                        onClick={() => {
                          setMessage("");
                          setSelected({ ...workspace, admins });
                        }}
                      >
                        Recover ownership
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {!data.workspaces.length && (
            <p role="status" className="p-5 text-sm text-slate-300">
              No matching workspaces.
            </p>
          )}
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-5 py-3 text-xs text-slate-400">
            <p>
              {data.total} {data.total === 1 ? "workspace" : "workspaces"} · Page {page} of{" "}
              {Math.max(1, Math.ceil(data.total / data.pageSize))}
            </p>
            {(page > 1 || data.total > data.pageSize) && (
              <div className="flex gap-2">
                <button className={button} type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                <button
                  className={button}
                  type="button"
                  disabled={page * data.pageSize >= data.total}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </footer>
        </div>
      )}
      {selected && !error && (
        <OwnershipDialog workspace={selected} action={{ mode: "recover", auth: "password" }} onClose={close} />
      )}
    </WorkspacePage>
  );
}
