import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { stepDuration, type ReviewStep } from "@/lib/run-review";
import {
  STEP_REGRESSION_MS,
  STEP_REGRESSION_PERCENT,
  type RunComparison,
  type StepComparison,
} from "@/lib/run-comparison";
import type { StepResult } from "../RunDetailClient";
import { Glyph, StatusIcon, titleCase } from "../run-history/presentation";
import Icon from "../navbar/Icon";
import StepMap from "../StepMap";
import SnapshotExplorer, { resolveMode, type Inspector, type SnapshotMode } from "./SnapshotExplorer";
import RunImages, { imageUrl } from "./RunImages";
import "./run-review.css";

type Props = {
  runId: string;
  live: boolean;
  failed: boolean;
  items: ReviewStep[];
  triage: ReactNode;
  evidence: (step: StepResult) => ReactNode;
  visualDiff: (step: StepResult) => ReactNode;
};
type View = "screenshot" | "compare" | "snapshots" | "timeline" | "analysis" | "results";
type Filter = "All" | "Checks" | "Actions" | "Failed" | "Slower";
const isFailed = (step: StepResult) => ["failed", "error"].includes(step.status);
const duration = (ms: number | null) => (ms == null ? "—" : ms < 1000 ? ms + "ms" : (ms / 1000).toFixed(2) + "s");
const delta = (ms: number | null) =>
  ms === null ? "" : (ms > 0 ? "+" : ms < 0 ? "−" : "") + duration(Math.abs(ms));
const number = (step: StepResult) => String(step.stepIndex + 1).padStart(2, "0");
const threshold = `At least ${STEP_REGRESSION_PERCENT}% and ${STEP_REGRESSION_MS} ms slower than the last matching pass`;
const NO_EVIDENCE: Inspector = {
  provenance: { attempt: 1, browser: "", deviceProfileKey: "", environment: "" },
  snapshots: [],
  events: [],
  artifacts: [],
  warnings: [],
};
function linkedIndex() {
  const match = /^#run-step-(\d+)$/.exec(window.location.hash);
  return match ? Number(match[1]) : null;
}

function StepList({
  items,
  selected,
  changes,
  choose,
  mobile,
  close,
  searchRef,
  query,
  setQuery,
  filter,
  setFilter,
}: {
  items: ReviewStep[];
  selected?: ReviewStep;
  changes: Map<number, StepComparison>;
  choose: (item: ReviewStep) => void;
  mobile: boolean;
  close: () => void;
  query: string;
  setQuery: (value: string) => void;
  filter: Filter;
  setFilter: (value: Filter) => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [opened, setOpened] = useState<Set<string> | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = query.toLowerCase().trim();
  const groups = new Map<string, ReviewStep[]>();
  const counts: Record<Filter, number> = { All: items.length, Checks: 0, Actions: 0, Failed: 0, Slower: 0 };
  for (const row of items) {
    const { step, label, phase, isCheck, expected } = row;
    const category = isCheck ? "Checks" : "Actions";
    const slower = changes.get(step.stepIndex)?.regression;
    counts[category]++;
    if (isFailed(step)) counts.Failed++;
    if (slower) counts.Slower++;
    if (
      filter !== "All" &&
      filter !== category &&
      !(filter === "Failed" && isFailed(step)) &&
      !(filter === "Slower" && slower)
    )
      continue;
    if (
      term &&
      ![step.stepIndex + 1, number(step), label, expected, step.selector, step.action, phase, step.status]
        .join(" ")
        .toLowerCase()
        .includes(term)
    )
      continue;
    if (!groups.has(phase)) groups.set(phase, []);
    groups.get(phase)!.push(row);
  }
  const expanded =
    opened ??
    new Set(term || filter !== "All" || groups.size === 1 ? groups.keys() : selected ? [selected.phase] : []);
  const allOpen = groups.size > 0 && [...groups.keys()].every((name) => expanded.has(name));
  const selectedIndex = selected?.step.stepIndex;
  const phase = selected?.phase;
  useEffect(() => {
    if (!phase) return;
    setOpened((prev) => (prev && !prev.has(phase) ? new Set(prev).add(phase) : prev));
  }, [phase, selectedIndex]);
  useEffect(() => {
    const container = list.current;
    const row = container?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!container || !row) return;
    const rect = row.getBoundingClientRect(),
      bounds = container.getBoundingClientRect();
    if (rect.bottom > bounds.bottom || rect.top < bounds.top)
      container.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
  }, [selectedIndex, opened, mobile, filter, term]);
  const reset = () => {
    setFilter("All");
    setQuery("");
    setOpened(null);
  };
  return (
    <nav className="rr-steps" data-open={mobile} aria-label="Test steps">
      <div className="rr-filters">
        <div>
          <h2>Test steps</h2>
          <button
            type="button"
            disabled={!groups.size}
            onClick={() => setOpened(new Set(allOpen ? [] : groups.keys()))}
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
          <button type="button" className="rr-mobile rr-btn" aria-label="Close steps" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <label className="rr-search">
          <Glyph name="search" />
          <input
            type="search"
            placeholder="Find a step or selector"
            aria-label="Find a step or selector"
            ref={searchRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpened(null);
              if (list.current) list.current.scrollTop = 0;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const first = groups.values().next().value?.[0];
                if (first) {
                  choose(first);
                  e.currentTarget.blur();
                }
              }
              if (e.key === "Escape") {
                reset();
                e.currentTarget.blur();
              }
            }}
          />
          <kbd>/</kbd>
        </label>
        <div className="rr-filters-row">
          {(Object.keys(counts) as Filter[]).map(
            (f) =>
              (counts[f] > 0 || f === "All" || f === filter) && (
                <button
                  key={f}
                  type="button"
                  aria-pressed={filter === f}
                  className={f === "Slower" ? "rr-warn" : f === "Failed" ? "rr-error" : ""}
                  title={f === "Slower" ? threshold : undefined}
                  onClick={() => {
                    setFilter(f);
                    setOpened(null);
                    if (list.current) list.current.scrollTop = 0;
                  }}
                >
                  {f} <span>{counts[f]}</span>
                </button>
              ),
          )}
        </div>
      </div>
      <div className="rr-list" ref={list}>
        {!groups.size && (
          <p className="rr-notice">
            {items.length ? "No matching steps." : "Waiting for step evidence."}{" "}
            {!!items.length && (
              <button type="button" onClick={reset}>
                Clear filters
              </button>
            )}
          </p>
        )}
        {[...groups].map(([name, rows]) => (
          <div key={name}>
            <button
              type="button"
              className="rr-group"
              aria-expanded={expanded.has(name)}
              data-current={name === phase}
              onClick={() => {
                const next = new Set(expanded);
                if (next.has(name)) next.delete(name);
                else next.add(name);
                setOpened(next);
              }}
            >
              <Icon name={expanded.has(name) ? "down" : "next"} />
              <span>{name}</span>
              {rows.some((item) => isFailed(item.step)) && (
                <span className="rr-error" aria-label="Contains a failure">
                  <Glyph name="failed" circle />
                </span>
              )}
              {rows.some((item) => changes.get(item.step.stepIndex)?.regression) && (
                <span className="rr-warn" title={threshold}>
                  <Glyph name="trends" />
                </span>
              )}
              <small>
                {rows.length} {rows.length === 1 ? "step" : "steps"}
              </small>
            </button>
            {expanded.has(name) &&
              rows.map((item) => {
                const { step, label } = item;
                const change = changes.get(step.stepIndex);
                return (
                  <button
                    key={step.stepIndex}
                    className="rr-step"
                    type="button"
                    aria-current={step.stepIndex === selectedIndex ? "step" : undefined}
                    onClick={() => choose(item)}
                    title={
                      label +
                      " · " +
                      step.status +
                      (change?.regression ? " · " + delta(change.durationDeltaMs) + " vs last pass" : "")
                    }
                  >
                    <span>{number(step)}</span>
                    <span className="rr-status" data-status={step.status} aria-label={step.status}>
                      {step.status === "passed" ? <Glyph name="check" /> : <StatusIcon status={step.status} />}
                    </span>
                    <span>
                      {label}
                      {step.selector && <code title={step.selector}>{step.selector}</code>}
                    </span>
                    <span className={change?.regression ? "rr-warn" : ""}>
                      {stepDuration(step)}
                      {change?.regression && <small>{delta(change.durationDeltaMs)}</small>}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
      </div>
    </nav>
  );
}

function ComparisonSummary({
  comparison,
  match,
  step,
  loading,
  error,
}: {
  comparison?: RunComparison;
  match?: StepComparison;
  step: StepResult;
  loading: boolean;
  error?: string;
}) {
  if (loading) return <span>Checking previous runs…</span>;
  if (!comparison?.available) return <span>{error || comparison?.reason || "No matching passing run."}</span>;
  const href =
    "/dashboard/runs/" + comparison.baselineRunId + (match ? "#run-step-" + match.baselineStepIndex : "");
  return (
    <>
      <a href={href} title={new Date(comparison.baselineCreatedAt).toLocaleString()}>
        Last pass #{comparison.baselineRunId.slice(-8)} <Icon name="external" />
      </a>
      <span>
        Run {duration(comparison.baselineDuration)}{" "}
        {comparison.durationDeltaMs != null && "(" + delta(comparison.durationDeltaMs) + ")"}
      </span>
      {match ? (
        <span className={match.regression ? "rr-warn" : ""} title={threshold}>
          Step {match.baselineStepIndex + 1} {match.baselineStatus} · {duration(match.baselineDuration)} →{" "}
          {duration(step.duration)} {match.durationDeltaMs != null && "(" + delta(match.durationDeltaMs) + ")"}
        </span>
      ) : (
        <span>No matching step in that run.</span>
      )}
      {comparison.regressionCount > 0 && (
        <span className="rr-warn" title={threshold}>
          {comparison.regressionCount} slower {comparison.regressionCount === 1 ? "step" : "steps"}
        </span>
      )}
    </>
  );
}

export default function RunReview({ runId, items: results, live, failed, triage, evidence, visualDiff }: Props) {
  const inspector = useQuery({
    queryKey: ["run-inspector", runId, live],
    queryFn: ({ signal }) => fetchJson<Inspector>(`/api/runs/${runId}/inspector`, { signal }),
    refetchInterval: live ? 2500 : false,
    // The key changes when a live run finishes. Keep its captures on screen.
    placeholderData: keepPreviousData,
  });
  const comparison = useQuery({
    queryKey: ["run-comparison", runId],
    queryFn: ({ signal }) => fetchJson<RunComparison>(`/api/runs/${runId}/comparison`, { signal }),
    enabled: !live,
    retry: false,
  });
  const changes = useMemo(
    () => new Map(comparison.data?.available ? comparison.data.steps.map((s) => [s.stepIndex, s]) : []),
    [comparison.data],
  );
  // Captures can arrive before their result during a run, or outlive it.
  const items = useMemo(() => {
    const retained = new Map(results.map((item) => [item.step.stepIndex, item]));
    for (const capture of inspector.data?.snapshots ?? []) {
      if (!retained.has(capture.stepIndex))
        retained.set(capture.stepIndex, {
          label: "Captured step " + (capture.stepIndex + 1),
          phase: "Captured steps",
          isCheck: false,
          expected: null,
          step: {
            id: capture.id,
            stepIndex: capture.stepIndex,
            stepId: capture.stepId,
            action: "capture",
            selector: "",
            status: live ? "pending" : "captured",
            screenshot: null,
            screenshotPath: null,
            diffPath: null,
            diffPercent: null,
            diffPixels: null,
            duration: null,
            healedSelector: null,
            errorMessage: null,
          },
        });
    }
    return [...retained.values()].sort((a, b) => a.step.stepIndex - b.step.stepIndex);
  }, [results, inspector.data, live]);
  const [index, setIndex] = useState(linkedIndex);
  const [requested, setView] = useState<View | null>(null);
  const [mode, setMode] = useState<SnapshotMode>("after");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");
  const [linked, setLinked] = useState<{ index: number; url: string; copied: boolean } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  const firstFailure = items.find((item) => isFailed(item.step));
  const selected =
    items.find((item) => item.step.stepIndex === index) || firstFailure || (live ? items.at(-1) : items[0]);
  const step = selected?.step;
  const position = selected ? items.indexOf(selected) : -1;
  const tools = step ? evidence(step) : null;
  const matched = step ? changes.get(step.stepIndex) : undefined;
  const captures = (inspector.data?.snapshots || []).filter(
    (c) => step && c.stepIndex === step.stepIndex && (!c.stepId || !step.stepId || c.stepId === step.stepId),
  );
  const image = step && imageUrl(runId, step);
  const stoppedAt = firstFailure && step && firstFailure.step.stepIndex < step.stepIndex ? firstFailure : undefined;
  const didNotRun = step?.status === "skipped" && !image && !captures.length;
  const fallback: View = !step
    ? triage
      ? "analysis"
      : "timeline"
    : tools && !image
      ? "results"
      : captures.length || inspector.isPending || didNotRun
        ? "snapshots"
        : image
          ? "screenshot"
          : "results";
  const view =
    (requested === "screenshot" && !image) ||
    (requested === "results" && !step) ||
    (requested === "analysis" && !triage)
      ? fallback
      : (requested ?? fallback);
  const choose = useCallback((item?: ReviewStep, fromList = false) => {
    if (!item) return;
    if (!fromList) {
      setFilter("All");
      setQuery("");
    }
    setIndex(item.step.stepIndex);
    setPlaying(false);
    setLinked(null);
    setDrawer(false);
    setView((old) => (old === "analysis" || old === "results" || old === "timeline" ? null : old));
  }, []);
  const changeView = (view: View) => {
    if (view === "snapshots") setInspectorOpen(true);
    setView(view);
    setPlaying(false);
  };
  const shownMode = resolveMode(captures, mode);
  const togglePlay = () => {
    if (!playing) {
      setFilter("All");
      setQuery("");
      setView("screenshot");
      setLinked(null);
      if (position === items.length - 1) setIndex(items[0]?.step.stepIndex ?? null);
    }
    setPlaying((value) => !value);
  };
  useEffect(() => {
    if (!playing) return;
    const next = items[position + 1];
    if (!next) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setIndex(next.step.stepIndex), 1200);
    return () => clearTimeout(timer);
  }, [position, items, playing]);
  useEffect(() => {
    const onHash = () => {
      setFilter("All");
      setQuery("");
      setPlaying(false);
      setView(null);
      setIndex(linkedIndex());
      setLinked(null);
      setDrawer(false);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.defaultPrevented ||
        document.querySelector('dialog[open],[aria-modal="true"]')
      )
        return;
      const target = e.target as HTMLElement;
      if (target.closest("input,textarea,select,[contenteditable=true],[role=tablist],video")) return;
      if (target !== document.body && target.id !== "workspace-main" && !root.current?.parentElement?.contains(target)) return;
      if (e.key === "Escape") {
        setPlaying(false);
        setDrawer(false);
        setLinked(null);
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        setPlaying(false);
        setDrawer(true);
        requestAnimationFrame(() => searchRef.current?.focus());
        return;
      }
      if (!items.length) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        choose(items[position + (e.key === "ArrowRight" ? 1 : -1)]);
      }
      if (e.key === " " && !target.closest("button,a,summary") && items.length > 1) {
        e.preventDefault();
        togglePlay();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const resize = () => {
      const top = node.getBoundingClientRect().top + window.scrollY;
      node.style.setProperty("--rr-offset", Math.ceil(top + 18) + "px");
    };
    const observer = new ResizeObserver(resize);
    // Anything above the shell can change height: the gate section, an alert.
    const run = node.closest(".execution-detail");
    if (run) observer.observe(run);
    resize();
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, []);
  async function copyLink() {
    if (!step) return;
    const url = new URL("/dashboard/runs/" + encodeURIComponent(runId), window.location.origin);
    url.hash = "run-step-" + step.stepIndex;
    let copied = false;
    try {
      await navigator.clipboard.writeText(url.href);
      copied = true;
    } catch {
      /* Offer a selectable URL on HTTP or when clipboard access is denied. */
    }
    setLinked({ index: step.stepIndex, url: url.href, copied });
  }
  const timelineName = failed || firstFailure ? "Failure timeline" : "Events";
  return (
    <div className="rr-run">
      <StepMap
        steps={items.map((item) => item.step)}
        selected={step?.stepIndex}
        onSelect={(next) => choose(items.find((item) => item.step.stepIndex === next))}
      />
      <section ref={root} className="rr-shell" aria-label="Snapshot Explorer">
        <StepList
          filter={filter}
          setFilter={setFilter}
          query={query}
          setQuery={setQuery}
          items={items}
          selected={selected}
          changes={changes}
          choose={(item) => choose(item, true)}
          mobile={drawer}
          close={() => setDrawer(false)}
          searchRef={searchRef}
        />
        <div className="rr-main" data-inspector={inspectorOpen && (view === "screenshot" || (view === "snapshots" && !inspector.isPending))}>
          <header className="rr-heading">
            <div className="rr-caption" aria-live="polite">
              <div className="rr-kicker">
                <b>{selected?.isCheck ? "Assertion" : step?.action || "Run evidence"}</b>
                {step?.selector && <code>{step.selector}</code>}
                {step && (
                  <>
                    {" "}
                    <span>
                      Step {step.stepIndex + 1}
                      {items.at(-1)?.step.stepIndex === items.length - 1 ? " of " + items.length : ""}
                    </span>
                    {step.status !== "skipped" && <span>{duration(step.duration)}</span>}
                  </>
                )}
              </div>
              {index !== null && step?.stepIndex !== index && !live && !inspector.isPending && (
                <p className="rr-warn">The linked step is unavailable. Showing the default selection.</p>
              )}
              <h2>{selected?.label || (live ? "Waiting for results…" : "No step results")}</h2>
              {step && (
                <div className="rr-verdict">
                  <span className="rr-status" data-status={step.status}>
                    <StatusIcon status={step.status} />
                    {selected.isCheck ? "Check " + step.status : titleCase(step.status)}
                  </span>
                  {selected.expected && (
                    <span>
                      Expected · <strong>{selected.expected}</strong>
                    </span>
                  )}
                  {matched?.regression && (
                    <span className="rr-warn" title={threshold}>
                      <Glyph name="trends" /> Slower by {duration(matched.durationDeltaMs)} (
                      {Math.round(matched.durationDeltaPercent ?? 0)}%)
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="rr-actions">
              <button
                className="rr-btn rr-mobile"
                onClick={() => {
                  setPlaying(false);
                  setDrawer(true);
                }}
              >
                Steps
              </button>
              {step && captures.length > 0 && (
                <div className="rr-modes" role="group" aria-label="Snapshot state">
                  {(["before", "after", "diff"] as const).map((item) => (
                    <button
                      key={item}
                      type="button"
                      aria-label={`Step ${step.stepIndex + 1} ${item === "diff" ? "state diff" : item + " snapshot"}`}
                      aria-pressed={view === "snapshots" && shownMode === item}
                      disabled={resolveMode(captures, item) !== item}
                      onClick={() => {
                        setMode(item);
                        setPlaying(false);
                        if (view !== "snapshots") setView("snapshots");
                      }}
                    >
                      {titleCase(item)}
                    </button>
                  ))}
                </div>
              )}
              {step && (
                <>
                  <button
                    className="rr-btn"
                    aria-label="Previous step"
                    title="Previous step (←)"
                    disabled={position <= 0}
                    onClick={() => choose(items[position - 1])}
                  >
                    <span className="rr-prev">
                      <Icon name="next" />
                    </span>
                  </button>
                  <button
                    className="rr-btn"
                    aria-label="Next step"
                    title="Next step (→)"
                    disabled={position === items.length - 1}
                    onClick={() => choose(items[position + 1])}
                  >
                    <Icon name="next" />
                  </button>
                  <button
                    type="button"
                    className="rr-btn"
                    disabled={items.length < 2}
                    aria-label={playing ? "Pause" : "Play screenshots"}
                    title={playing ? "Pause" : "Play recorded steps (Space)"}
                    onClick={togglePlay}
                  >
                    <svg
                      aria-hidden="true"
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d={playing ? "M8 5v14M16 5v14" : "M6 4l13 8-13 8z"} />
                    </svg>
                  </button>
                  <button
                    className="rr-btn"
                    aria-label="Copy step link"
                    title="Copy a link for workspace members"
                    onClick={copyLink}
                  >
                    <svg
                      aria-hidden="true"
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M10 14l4-4M8 11l-3 3a4 4 0 005 6l4-4M16 13l3-3a4 4 0 00-5-6l-4 4" />
                    </svg>
                  </button>
                </>
              )}
              {firstFailure && firstFailure !== selected && (
                <button className="rr-btn rr-error" onClick={() => choose(firstFailure)}>
                  First failure
                </button>
              )}
            </div>
            {linked && linked.index === step?.stepIndex && (
              <div role="status" className="rr-link">
                {linked.copied ? (
                  "Step link copied · Workspace access required"
                ) : (
                  <input readOnly aria-label="Step link" value={linked.url} onFocus={(e) => e.target.select()} />
                )}
                <button aria-label="Dismiss step link" onClick={() => setLinked(null)}>
                  <Icon name="close" />
                </button>
              </div>
            )}
            {step?.errorMessage && <p className="rr-error rr-error-message">{step.errorMessage}</p>}
          </header>
          <div className="rr-toolbar">
            {image && (
              <button aria-pressed={view === "screenshot"} onClick={() => changeView("screenshot")}>
                <Icon name="browser" /> Screenshot
              </button>
            )}
            {step && (
              <button aria-pressed={view === "compare"} onClick={() => changeView("compare")}>
                Compare
              </button>
            )}
            {step && (
              <button
                aria-pressed={view === "snapshots"}
                onClick={() => changeView("snapshots")}
                title="Inspect selectors and page state"
              >
                <Icon name="collapse" />
                Inspect
              </button>
            )}
            {(tools || (!image && !captures.length && step && !didNotRun)) && (
              <button aria-pressed={view === "results"} onClick={() => changeView("results")}>
                {step?.healedSelector ? "Healing" : "Results"}
              </button>
            )}
            {(failed || inspector.data?.events.length || inspector.data?.artifacts.length || !step) && (
              <button aria-pressed={view === "timeline"} onClick={() => changeView("timeline")}>
                {timelineName}
              </button>
            )}
            {triage && (
              <button aria-pressed={view === "analysis"} onClick={() => changeView("analysis")}>
                <Icon name="ai" />
                AI investigation
              </button>
            )}
            {step && visualDiff(step)}
            {!!inspector.data?.snapshots.length && (
              <span className="rr-count">{inspector.data.snapshots.length} captures</span>
            )}
            {step && (view === "snapshots" || view === "screenshot") && (
              <button
                type="button"
                className="rr-toggle"
                aria-controls="run-inspector"
                aria-expanded={inspectorOpen}
                onClick={() => setInspectorOpen((open) => !open)}
              >
                {inspectorOpen ? "Hide inspector" : "Show inspector"}
              </button>
            )}
          </div>
          {view === "compare" && step && (
            <div className="rr-compare-summary">
              {live ? (
                "Run comparison is available after execution."
              ) : (
                <ComparisonSummary
                  comparison={comparison.data}
                  match={matched}
                  step={step}
                  loading={comparison.isPending}
                  error={comparison.error?.message}
                />
              )}
            </div>
          )}
          {view === "compare" && step && (
            <RunImages
              items={items}
              runId={runId}
              step={step}
              comparison={matched}
              compare
              live={live}
              captures={captures}
            />
          )}
          {view === "analysis" && (
            <div className="rr-report">
              {firstFailure && (
                <p className="rr-analysis-source">
                  Investigating the first failure · Step {firstFailure.step.stepIndex + 1} · {firstFailure.label}
                </p>
              )}
              {triage}
            </div>
          )}
          {view === "results" && (
            <div className="rr-report">
              {tools ?? (
                <p className="rr-notice">
                  {live
                    ? "Waiting for evidence…"
                    : "No screenshot or additional results were retained for this step."}
                </p>
              )}
            </div>
          )}
          {(view === "snapshots" || view === "timeline" || view === "screenshot") && (
            <>
              {inspector.error && (
                <p role="alert" className="rr-notice">
                  {inspector.error.message}
                </p>
              )}
              {inspector.isPending && view !== "screenshot" ? (
                <p className="rr-notice">Loading captured state…</p>
              ) : (
                <SnapshotExplorer
                  key={step?.stepIndex ?? "run"}
                  data={inspector.data ?? NO_EVIDENCE}
                  runId={runId}
                  review={selected}
                  captures={captures}
                  mode={mode}
                  timeline={view === "timeline"}
                  failedStep={stoppedAt?.step.stepIndex}
                  preview={
                    didNotRun ? (
                      <div className="rr-skipped">
                        <strong>This step did not run</strong>
                        <p>
                          {stoppedAt
                            ? `The run stopped at step ${stoppedAt.step.stepIndex + 1}, so there is no snapshot here.`
                            : "It was skipped, so there is no snapshot here."}
                        </p>
                        {stoppedAt && (
                          <button type="button" className="rr-btn" onClick={() => choose(stoppedAt)}>
                            Go to failed step
                          </button>
                        )}
                      </div>
                    ) : view === "screenshot" && step ? (
                      <RunImages
                        items={items}
                        runId={runId}
                        step={step}
                        comparison={matched}
                        compare={false}
                        live={live}
                        captures={captures}
                      />
                    ) : undefined
                  }
                  inspectorOpen={inspectorOpen}
                  setInspectorOpen={setInspectorOpen}
                />
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
