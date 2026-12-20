import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { fetchJson } from "@/lib/fetch-json";
import type { HealSuggestion } from "@/lib/types";
import Icon from "./navbar/Icon";
import { relativeTime } from "./dashboard-home";
import { titleCase } from "./run-history/presentation";
import "./execution.css";

const filters = ["all", "pending", "approved", "rejected"] as const;
const tone = { pending: "amber", approved: "green", rejected: "muted" };
export default function HealingQueueClient({ suggestions }: { suggestions: HealSuggestion[] }) {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "flows:write");
  const client = useQueryClient();
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const [selectedId, select] = useState("");
  const [search, setSearch] = useState("");
  const review = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "approve" | "reject" }) =>
      fetchJson(`/api/healing/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      }),
    onSuccess: async () => {
      await Promise.all(
        ["healing", "stats", "flows"].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
      select("");
    },
  });
  const needle = search.trim().toLowerCase();
  const filtered = suggestions
    .filter(
      (s) =>
        (filter === "all" || s.status === filter) &&
        [s.flow?.name, s.originalSelector, s.suggestedSelector].some((text) =>
          text?.toLowerCase().includes(needle),
        ),
    )
    .sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
  const selected = filtered.find((s) => s.id === selectedId) ?? filtered[0];

  return (
    <div className="ex-workspace">
      <header className="ex-head">
        <h1 className="font-display">Healing queue</h1>
        <Link to="/dashboard/runs" className="ex-link">
          <Icon name="run" /> Run history
        </Link>
        <button
          type="button"
          title="Refresh suggestions"
          aria-label="Refresh suggestions"
          className="ex-button ex-square"
          onClick={() => void client.invalidateQueries({ queryKey: ["healing"] })}
        >
          <Icon name="refresh" />
        </button>
      </header>
      <div className="ex-pills" role="group" aria-label="Review status">
        {filters.map((status) => (
          <button
            key={status}
            type="button"
            aria-pressed={status === filter}
            data-tone={status === "all" ? undefined : tone[status]}
            onClick={() => setFilter(status)}
          >
            {titleCase(status)}
            <strong>
              {status === "all" ? suggestions.length : suggestions.filter((s) => s.status === status).length}
            </strong>
          </button>
        ))}
      </div>
      {review.error && (
        <p role="alert" className="ex-error">
          {review.error.message}
        </p>
      )}
      <div className="ex-grid ex-healing">
        <section className="ex-box ex-catalog" aria-label="AI repair suggestions">
          <div>
            <input
              type="search"
              className="w-full"
              aria-label="Search tests or selectors"
              placeholder="Search tests or selectors"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {filtered.map((s) => (
            <button
              type="button"
              key={s.id}
              aria-pressed={s === selected}
              onClick={() => select(s.id)}
              className={"ex-suggestion " + (s === selected ? "ex-active" : "")}
            >
              <span className="ex-tools">
                <span className="ex-status" data-tone={tone[s.status]}>
                  {s.status}
                </span>
                <time dateTime={s.createdAt} className="ml-auto">
                  {relativeTime(s.createdAt)}
                </time>
              </span>
              <strong>{s.flow?.name || "Unnamed test"}</strong>
              <span>
                Step {s.stepIndex + 1} · {Math.round(s.confidence * 100)}% confidence
              </span>
            </button>
          ))}
          {!selected && (
            <div className="ex-empty">
              <span className="ex-icon">
                <Icon name="ai" />
              </span>
              <strong>{suggestions.length ? "No matching suggestions" : "No repair suggestions yet"}</strong>
              {suggestions.length ? (
                <button
                  type="button"
                  className="ex-button"
                  onClick={() => {
                    setFilter("all");
                    setSearch("");
                  }}
                >
                  Clear filters
                </button>
              ) : (
                <p>When a run identifies a replacement selector, you can review it here.</p>
              )}
            </div>
          )}
        </section>
        {selected && (
          <section className="ex-box ex-catalog" aria-label="Review suggestion">
            <div>
              <div className="ex-tools">
                <h2>{selected.flow?.name || "Unnamed test"}</h2>
                <span className="ex-status" data-tone={tone[selected.status]}>
                  {selected.status}
                </span>
              </div>
              <p className="ex-note">
                Step {selected.stepIndex + 1} · {Math.round(selected.confidence * 100)}% confidence
              </p>
            </div>
            <div>
              <h3>Selector change</h3>
              <div className="ex-diff">
                <code>− {selected.originalSelector}</code>
                <code>+ {selected.suggestedSelector}</code>
              </div>
              <p className="ex-note">{selected.reasoning}</p>
              {selected.status === "pending" && editable && (
                <div className="ex-actions mt-4">
                  <button
                    type="button"
                    disabled={review.isPending}
                    className="ex-button ex-primary"
                    onClick={() => review.mutate({ id: selected.id, action: "approve" })}
                  >
                    <Icon name="case" />
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={review.isPending}
                    className="ex-button"
                    onClick={() => review.mutate({ id: selected.id, action: "reject" })}
                  >
                    Reject
                  </button>
                </div>
              )}
              {selected.reviewedAt && (
                <p className="ex-note">Reviewed {new Date(selected.reviewedAt).toLocaleString()}</p>
              )}
            </div>
            <div className="ex-actions justify-between">
              <Link className="ex-link" to="/dashboard/flows/$id" params={{ id: selected.flowId }}>
                View test <Icon name="next" />
              </Link>
              <Link className="ex-link" to="/dashboard/runs/$id" params={{ id: selected.runId }}>
                View run <Icon name="next" />
              </Link>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
