import { useProjects } from "@/components/Projects";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { failureClustersQueryOptions, type FailureClusterPage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import { relativeTime } from "./dashboard-home";
import { Glyph, titleCase } from "./run-history/presentation";
import FailureDetails, { type Draft } from "./failure-inbox/FailureDetails";
import {
  FailureStatus,
  Mark,
  Owner,
  Priority,
  priorities,
  views,
  type Cluster,
  type Member,
  type View,
} from "./failure-inbox/presentation";

function StatusFilters({
  view,
  counts,
  onChange,
}: {
  view: View;
  counts: FailureClusterPage["counts"];
  onChange: (view: View) => void;
}) {
  const totals = counts && {
    ...counts,
    unresolved: counts.open + counts.acknowledged,
    all: counts.open + counts.acknowledged + counts.resolved + counts.ignored,
  };
  return (
    <div role="group" aria-label="Filter failures by status" className="fi-views">
      {views.map((name) => (
        <button
          key={name}
          type="button"
          aria-label={titleCase(name)}
          aria-describedby={"failure-count-" + name}
          data-status={name}
          aria-pressed={name === view}
          onClick={() => onChange(name)}
        >
          <Mark name={name} size={18} />
          {titleCase(name)}
          <strong id={"failure-count-" + name}>{totals?.[name].toLocaleString() ?? "—"}</strong>
        </button>
      ))}
    </div>
  );
}

export default function FailureInbox({ initialCluster = "" }: { initialCluster?: string }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const workspaceId = user?.activeWorkspace?.id;
  const [view, setView] = useState<View>("unresolved");
  const [owner, setOwner] = useState<"mine" | "unassigned" | "">("");
  const [priority, setPriority] = useState("");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({});
  const selectedButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const filtered = Boolean(search || owner || priority);

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 180);
    return () => clearTimeout(timer);
  }, [search]);

  const { projectId } = useProjects();
  const { data, isLoading, error } = useQuery(
    failureClustersQueryOptions({
      projectId,
      status: view === "all" ? "" : view,
      mine: owner === "mine",
      unassigned: owner === "unassigned",
      priority,
      search: term,
      cursor: cursors.at(-1),
      counts: true,
      workspaceId,
    }),
  );
  const members = useQuery({
    queryKey: ["quality", "assignees", workspaceId],
    queryFn: () => fetchJson<Member[]>("/api/quality/assignees"),
  });
  const row = initialCluster ? data?.items.find((item) => item.id === initialCluster) : data?.items[0];
  // A link from a tracker can point outside the current page or view.
  const focused = useQuery({
    queryKey: ["quality", "focused-cluster", workspaceId, initialCluster],
    queryFn: () => fetchJson<Cluster>(`/api/defects/clusters/${encodeURIComponent(initialCluster)}/context`),
    enabled: !!initialCluster && !row && !isLoading,
    retry: false,
  });
  const selected = row ?? (initialCluster ? focused.data : undefined);
  const empty = !initialCluster && data?.items.length === 0;
  const select = (cluster?: string) =>
    navigate({
      to: "/dashboard/quality",
      search: { tab: "incidents", cluster },
      replace: !cluster,
      resetScroll: false,
    });

  function changePage(next: string[] = []) {
    setCursors(next);
    if (initialCluster) void select();
  }
  function clear() {
    setSearch("");
    setTerm("");
    setPriority("");
    setOwner("");
    setView("unresolved");
    changePage();
  }
  async function back() {
    const previous = selectedButton.current;
    await select();
    previous?.focus();
  }
  useEffect(() => {
    if (initialCluster && backButton.current?.offsetWidth) backButton.current.focus();
  }, [initialCluster]);

  return (
    <div className="fi-workspace" data-focused={!!initialCluster}>
      <StatusFilters
        view={view}
        counts={data?.counts}
        onChange={(value) => {
          setView(value);
          changePage();
        }}
      />
      <div className="fi-columns" data-empty={empty || (!initialCluster && !!error && !data)}>
        <section aria-label="Failure queue" className="fi-queue">
          <div className="fi-tools">
            <div className="fi-controls">
              <label className="fi-search">
                <Glyph name="search" />
                <input
                  type="search"
                  aria-label="Search failures or tests"
                  placeholder="Find a failure or test"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    changePage();
                  }}
                />
              </label>
              <select
                className="fi-field"
                aria-label="Filter failures by priority"
                value={priority}
                onChange={(e) => {
                  setPriority(e.target.value);
                  changePage();
                }}
              >
                <option value="">All priorities</option>
                {priorities.map((p) => (
                  <option key={p} value={p}>
                    {titleCase(p)}
                  </option>
                ))}
              </select>
            </div>
            <div className="fi-filters">
              <label>
                <input
                  type="checkbox"
                  checked={owner === "mine"}
                  onChange={(e) => {
                    setOwner(e.target.checked ? "mine" : "");
                    changePage();
                  }}
                />
                Assigned to me
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={owner === "unassigned"}
                  onChange={(e) => {
                    setOwner(e.target.checked ? "unassigned" : "");
                    changePage();
                  }}
                />
                Unassigned
              </label>
              {(filtered || view !== "unresolved") && (
                <button type="button" onClick={clear}>
                  Clear filters
                </button>
              )}
            </div>
          </div>
          {members.error && (
            <p role="alert" className="fi-message">
              Unable to load workspace members. Refresh to retry.
            </p>
          )}
          {error && (
            <p role="alert" className="fi-message">
              {error.message}
            </p>
          )}
          {isLoading && (
            <p role="status" className="fi-message">
              Loading failures…
            </p>
          )}
          {data?.items.length === 0 && (
            <div className="fi-empty" role="status">
              <Mark name="unresolved" size={32} />
              <p>No failures match this view.</p>
              <span>
                {filtered
                  ? "Try a different search or clear the filters."
                  : "Choose another status to see other failures."}
              </span>
            </div>
          )}
          {!!data?.items.length && (
            <ul aria-label="Failures" className="fi-list" key={cursors.length}>
              {data.items.map((item) => {
                const active = selected?.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      ref={active ? selectedButton : undefined}
                      aria-label={item.title}
                      aria-pressed={active}
                      aria-describedby={`failure-state-${item.id} failure-owner-${item.id}`}
                      onClick={() => void select(item.id)}
                    >
                      <span className="fi-row-top" id={"failure-state-" + item.id}>
                        <FailureStatus cluster={item} />
                        <Priority value={item.priority} />
                        <time dateTime={item.lastSeenAt} title={new Date(item.lastSeenAt).toLocaleString()}>
                          {relativeTime(item.lastSeenAt)}
                        </time>
                      </span>
                      <strong>{item.title}</strong>
                      <span className="fi-row-bottom" id={"failure-owner-" + item.id}>
                        <Owner id={item.assigneeId} members={members.data ?? []} />
                        {drafts[item.id] ? (
                          <span className="fi-draft">Draft</span>
                        ) : (
                          <span>
                            {item.occurrences} {item.occurrences === 1 ? "occurrence" : "occurrences"}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {(cursors.length > 0 || data?.nextCursor) && (
            <div className="fi-pages">
              <button type="button" disabled={!cursors.length} onClick={() => changePage(cursors.slice(0, -1))}>
                ← Previous failures
              </button>
              <button
                type="button"
                disabled={!data?.nextCursor}
                onClick={() => {
                  if (data?.nextCursor) changePage([...cursors, data.nextCursor]);
                }}
              >
                More failures →
              </button>
            </div>
          )}
        </section>
        <div className="fi-detail">
          {initialCluster && (
            <div className="fi-back" data-outside={!row && !isLoading}>
              <button type="button" ref={backButton} onClick={back}>
                <Mark name="back" />
                Back to list
              </button>
              {!row && selected && <span>Outside this view</span>}
            </div>
          )}
          {selected ? (
            <FailureDetails
              key={selected.id}
              cluster={selected}
              members={members.data ?? []}
              draft={drafts[selected.id]}
              onDraft={(draft) => setDrafts((previous) => ({ ...previous, [selected.id]: draft }))}
            />
          ) : (
            initialCluster &&
            (focused.error ? (
              <p className="fi-message" role="alert">
                {focused.error.message}
              </p>
            ) : (
              <p className="fi-message" role="status">
                Loading failure details…
              </p>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
