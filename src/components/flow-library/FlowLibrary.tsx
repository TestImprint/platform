import { useProjectSelection, useProjects } from "@/components/Projects";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FlowLibraryItem } from "@/lib/types";
import Icon from "../navbar/Icon";
import { Glyph } from "../run-history/presentation";
import FlowRow, { failing, passCount, type Pane } from "./FlowRow";

type Props = {
  flows: FlowLibraryItem[];
  onInspect: (id: string, pane: Pane) => void;
  onRun?: (id: string) => void;
};
type Sort = { field: "name" | "rate" | "date"; descending: boolean };
const views = ["All tests", "Failing", "Never run"] as const;
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const newest = (a: FlowLibraryItem, b: FlowLibraryItem) =>
  (b.runs[0]?.createdAt ?? "").localeCompare(a.runs[0]?.createdAt ?? "") ||
  b.createdAt.localeCompare(a.createdAt) ||
  names.compare(a.name, b.name);

function compareFlows(a: FlowLibraryItem, b: FlowLibraryItem, sort?: Sort) {
  if (!sort) return Number(failing(b)) - Number(failing(a)) || newest(a, b);
  const direction = sort.descending ? -1 : 1;
  if (sort.field === "name") return direction * names.compare(a.name, b.name) || newest(a, b);
  if (!a.runs.length || !b.runs.length) return b.runs.length - a.runs.length || newest(a, b);
  if (sort.field === "date") return -direction * newest(a, b);
  const rate = (flow: FlowLibraryItem) => passCount(flow.runs) / flow.runs.length;
  return direction * (rate(a) - rate(b)) || newest(a, b);
}

export default function FlowLibrary({ flows, onInspect, onRun }: Props) {
  const [term, setTerm] = useState("");
  const [type, setType] = useState("");
  const [suiteId, setSuiteId] = useState("");
  const [view, setView] = useState<(typeof views)[number]>("All tests");
  const [sort, setSort] = useState<Sort>();
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        document.querySelector('dialog[open], [role="dialog"]') ||
        (event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable]"))
      )
        return;
      event.preventDefault();
      search.current?.focus();
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  const suites = useMemo(() => {
    const entries = new Map(
      flows.flatMap((flow) => flow.suites.map((suite) => [suite.id, suite.name] as const)),
    );
    return [...entries].sort((a, b) => names.compare(a[1], b[1]));
  }, [flows]);
  const types = [...new Set(flows.map((flow) => flow.type))].sort();
  const query = term.trim().toLowerCase();
  const filtered = flows.filter(
    (flow) =>
      (!type || type === flow.type) &&
      (!suiteId || flow.suites.some((suite) => suite.id === suiteId)) &&
      (!query ||
        flow.name.toLowerCase().includes(query) ||
        flow.suites.some((suite) => suite.name.toLowerCase().includes(query))),
  );
  const groups = {
    "All tests": filtered,
    Failing: filtered.filter(failing),
    "Never run": filtered.filter((flow) => !flow.runs.length),
  };
  const rows = groups[view].sort((a, b) => compareFlows(a, b, sort));
  const selection = useProjectSelection("flowIds", rows);
  const { projectId, choose } = useProjects();
  const filters = [type, suites.find(([id]) => id === suiteId)?.[1] ?? suiteId, term.trim()].filter(Boolean);
  function clear() {
    setTerm("");
    setSuiteId("");
    setType("");
  }
  function column(field: Sort["field"], label: string) {
    const active = sort?.field === field;
    const descending = active ? sort.descending : field !== "date";
    return (
      <button
        title={field === "rate" ? "Sort by pass rate" : "Sort by " + label.toLowerCase()}
        onClick={() => setSort({ field, descending: !descending })}
      >
        {label}
        <Glyph name={active ? (descending ? "desc" : "asc") : "sort"} />
        {active && <span className="sr-only">{descending ? "descending" : "ascending"}</span>}
      </button>
    );
  }

  return (
    <>
      <div className="rh-toolbar fl-toolbar">
        <div className="rh-tabs" role="group" aria-label="Test results">
          {views.map((key) => (
            <button
              key={key}
              aria-pressed={view === key}
              onClick={() => setView(key)}
              data-status={key === "Failing" ? "failed" : undefined}
              title={key === "Failing" ? "The latest run failed or ended in error" : undefined}
            >
              {key} <span>{groups[key].length}</span>
            </button>
          ))}
        </div>
        <div className="rh-inline fl-filters">
          <label className="rh-search">
            <Glyph name="search" />
            <input
              ref={search}
              type="search"
              aria-label="Search tests and suites"
              placeholder="Search tests and suites"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
            {!term && <kbd>/</kbd>}
          </label>
          <label className="rh-control fl-select" data-active={!!type}>
            <Icon name="types" />
            <select aria-label="Test type" value={type} onChange={(event) => setType(event.target.value)}>
              <option value="">All types</option>
              {types.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <Icon name="down" />
          </label>
          <label className="rh-control fl-select" data-active={!!suiteId}>
            <Icon name="suite" />
            <select
              aria-label="Test suite"
              value={suiteId}
              onChange={(event) => setSuiteId(event.target.value)}
            >
              <option value="">All suites</option>
              {suites.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <Icon name="down" />
          </label>
        </div>
      </div>
      {filters.length > 0 && (
        <div className="rh-line fl-applied">
          <span>{filters.join(" · ")}</span>
          <button className="rh-link" onClick={clear}>
            Clear filters
          </button>
        </div>
      )}
      {selection.controls}
      {rows.length ? (
        <section aria-label="Tests">
          <div className="fl-grid fl-head">
            {column("name", "Test name")}
            <span>Type</span>
            <span className="fl-steps">Steps</span>
            {column("rate", "Last 10 runs")}
            {column("date", "Latest run")}
          </div>
          {rows.map((flow) => (
            <FlowRow
              key={flow.id}
              check={selection.check(flow.id, flow.name)}
              flow={flow}
              suiteId={suiteId}
              onInspect={(pane) => onInspect(flow.id, pane)}
              onRun={onRun && (() => onRun(flow.id))}
            />
          ))}
        </section>
      ) : (
        <div className="rh-empty">
          <h2 className="text-lg font-semibold">
            {!flows.length
              ? projectId === undefined ? "No tests in this workspace yet" : "No tests in this project yet"
              : !filtered.length
                ? "No matching tests"
                : view === "Never run"
                  ? "Every matching test has run"
                  : "No tests failed on their latest run"}
          </h2>
          {!flows.length && projectId !== undefined && <div className="mt-3 flex flex-wrap justify-center gap-4">
            <a href="/dashboard/cloud-recorder" className="rh-link">Record a test</a>
            <button className="rh-link" onClick={() => choose(undefined)}>Browse all tests to move here</button>
          </div>}
          {flows.length > 0 && (
            <button
              className="rh-link"
              onClick={() => {
                clear();
                setView("All tests");
              }}
            >
              Show all tests
            </button>
          )}
        </div>
      )}
      <footer className="rh-line rh-foot">
        <span role="status">
          {rows.length} of {flows.length} {flows.length === 1 ? "test" : "tests"}
        </span>
        <div className="fl-key">
          <span data-status="passed">Passed</span>
          <span data-status="failed">Failed</span>
          <span data-status="error">Error</span>
          <span>
            Oldest <Glyph name="right" /> Newest
          </span>
        </div>
      </footer>
    </>
  );
}
