import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { flowsQueryOptions, suitesQueryOptions } from "@/lib/api";
import type { RunHistoryData, RunHistoryFilters, RunHistoryRow } from "@/lib/run-history";
import Icon from "./navbar/Icon";
import { Glyph, titleCase } from "./run-history/presentation";
import RunOverview from "./run-history/RunOverview";
import RunTable from "./run-history/RunTable";
import RunDrawer from "./run-history/RunDrawer";
import "./run-history/run-history.css";

type Props = {
  data: RunHistoryData;
  workspaceId: string;
  filters: RunHistoryFilters;
};
type Update = (updates: RunHistoryFilters, replace?: boolean) => void;

const periods = [7, 30, 90, "all"] as const;
const triggers = ["manual", "schedule", "import", "retry", "triage", "draft_validation", "sample"];
const modes = ["cloud", "private", "external"];

function FilterSelect({
  label,
  field,
  options,
  filters,
  update,
}: {
  label: string;
  field: "flowId" | "suiteId" | "executionMode" | "triggerSource";
  options: { id: string; name: string }[];
  filters: RunHistoryFilters;
  update: Update;
}) {
  const value = filters[field] || "";
  return (
    <label>
      {label}
      <select value={value} aria-label={label} onChange={(e) => update({ [field]: e.target.value || undefined })}>
        <option value="">All {label.toLowerCase()}s</option>
        {value && !options.some((option) => option.id === value) && <option value={value}>{value}</option>}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function FilterFields({
  filters,
  update,
  clear,
  workspaceId,
}: Pick<Props, "filters" | "workspaceId"> & { update: Update; clear: () => void }) {
  const flowOptions = flowsQueryOptions(),
    suiteOptions = suitesQueryOptions();
  const flows = useQuery({ ...flowOptions, queryKey: [...flowOptions.queryKey, workspaceId] });
  const suites = useQuery({ ...suiteOptions, queryKey: [...suiteOptions.queryKey, workspaceId] });
  const option = (id: string) => ({ id, name: titleCase(id) });
  return (
    <div className="rh-filters" id="rh-filters">
      <FilterSelect label="Flow" field="flowId" options={flows.data ?? []} filters={filters} update={update} />
      <FilterSelect label="Suite" field="suiteId" options={suites.data ?? []} filters={filters} update={update} />
      <FilterSelect
        label="Trigger"
        field="triggerSource"
        options={triggers.map(option)}
        filters={filters}
        update={update}
      />
      <FilterSelect
        label="Runner"
        field="executionMode"
        options={modes.map(option)}
        filters={filters}
        update={update}
      />
      <button className="rh-link" onClick={clear}>
        Clear filters
      </button>
      {(flows.isError || suites.isError) && <span role="alert">Some filter options couldn’t load.</span>}
    </div>
  );
}

function StatusTabs({ filters, data, update }: Pick<Props, "filters" | "data"> & { update: Update }) {
  const { counts } = data;
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const statuses = new Set([
    "",
    "failed",
    "error",
    "running",
    "pending",
    "passed",
    "skipped",
    "preparing",
    ...Object.keys(counts),
  ]);
  if (filters.status) statuses.add(filters.status);
  return (
    <div className="rh-tabs" role="group" aria-label="Filter runs by status">
      {Array.from(statuses, (status) => {
        const selected = (filters.status ?? "") === status;
        const count = status ? (Object.hasOwn(counts, status) ? counts[status] : 0) : total;
        if (!count && !selected && !["", "failed", "running", "pending", "passed"].includes(status)) return null;
        return (
          <button
            key={status}
            aria-pressed={selected}
            data-status={status}
            data-empty={!!status && count===0}
            onClick={() => update({ status: status || undefined })}
          >
            {status ? titleCase(status) : "All runs"} <span>{count.toLocaleString()}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function RunHistoryClient({ data, filters, workspaceId }: Props) {
  const navigate = useNavigate({ from: "/dashboard/runs/" });
  const days = filters.days ?? 7;
  const filterCount = [filters.flowId, filters.suiteId, filters.executionMode, filters.triggerSource].filter(
    Boolean,
  ).length;
  const [filtersOpen, setFiltersOpen] = useState(filterCount > 0);
  const [trends, setTrends] = useState(false);
  const [selected, setSelected] = useState<RunHistoryRow>();
  const [highlighted, highlight] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  function update(changes: RunHistoryFilters, replace = false) {
    void navigate({
      to: "/dashboard/runs",
      search: (prev) => ({ ...prev, page: undefined, ...changes }),
      replace,
      resetScroll: changes.page !== undefined,
    });
  }
  function clear() {
    clearTimeout(debounce.current);
    debounce.current = undefined;
    if (search.current) search.current.value = "";
    void navigate({ to: "/dashboard/runs", search: { days: filters.days }, resetScroll: false });
  }
  useEffect(() => {
    // A previous navigation can finish while the user is still typing.
    if (debounce.current === undefined && search.current) search.current.value = filters.search ?? "";
  }, [filters.search]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        (event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable]"))
      )
        return;
      event.preventDefault();
      search.current?.focus();
    }
    window.addEventListener("keydown", shortcut);
    return () => {
      clearTimeout(debounce.current);
      window.removeEventListener("keydown", shortcut);
    };
  }, []);
  const hasFilters = Boolean(filters.status || filters.search || filterCount);
  function inspect(run: RunHistoryRow) {
    highlight(undefined);
    setSelected(run);
  }
  const interactions = { highlighted, highlight, inspect };
  return (
    <div className="run-history">
      <header className="rh-line">
        <h1 className="font-display">Runs</h1>
        <div className="rh-inline">
          <label className="rh-control rh-period">
            <Glyph name="calendar" />
            {days === "all" ? "All time" : `Last ${days} days`} <Icon name="down" />
            <select
              aria-label="Date range"
              value={days}
              onChange={(e) => {
                const value = periods.find((period) => String(period) === e.target.value);
                update({ days: value });
              }}
            >
              {periods.map((d) => (
                <option key={d} value={d}>
                  {d === "all" ? "All time" : `Last ${d} days`}
                </option>
              ))}
            </select>
          </label>
          <button
            className="rh-control"
            aria-expanded={trends}
            aria-controls="rh-trends"
            onClick={() => setTrends(!trends)}
          >
            <Glyph name="trends" /> Trends
          </button>
        </div>
      </header>
      <RunOverview {...interactions} data={data} days={days} trends={trends} />
      <div className="rh-toolbar">
        <StatusTabs filters={filters} data={data} update={update} />
        <div className="rh-inline">
          <label className="rh-search">
            <Glyph name="search" />
            <input
              ref={search}
              type="search"
              placeholder="Search flow, ID or URL"
              aria-label="Search runs"
              defaultValue={filters.search}
              onChange={(e) => {
                const value = e.target.value;
                clearTimeout(debounce.current);
                debounce.current = setTimeout(() => {
                  debounce.current = undefined;
                  update({ search: value || undefined }, true);
                }, 250);
              }}
            />
            <kbd>/</kbd>
          </label>
          <button
            className="rh-control"
            aria-expanded={filtersOpen}
            aria-controls="rh-filters"
            data-active={filterCount > 0}
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <Glyph name="filter" /> Filters{filterCount > 0 && ` (${filterCount})`}
          </button>
        </div>
      </div>
      {filtersOpen && <FilterFields workspaceId={workspaceId} filters={filters} update={update} clear={clear} />}
      <RunTable {...interactions} filters={filters} data={data} update={update} />
      {!data.rows.length && (
        <div className="rh-empty">
          <p>
            {hasFilters
              ? "No runs match these filters."
              : days === "all"
                ? "No runs yet. Run a flow or suite to see results here."
                : "No runs in the last " + days + " days."}
          </p>
          {hasFilters && (
            <button className="rh-link" onClick={clear}>
              Clear filters
            </button>
          )}
          {days !== "all" && (
            <button className="rh-link" onClick={() => update({ days: "all" })}>
              Search all time
            </button>
          )}
        </div>
      )}
      {selected && (
        <RunDrawer
          workspaceId={workspaceId}
          selected={selected}
          onSelect={inspect}
          onClose={() => setSelected(undefined)}
        />
      )}
    </div>
  );
}
