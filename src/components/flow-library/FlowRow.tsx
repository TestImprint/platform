import { ProjectBadge } from "@/components/Projects";
import { Link } from "@tanstack/react-router";
import type { FlowLibraryItem } from "@/lib/types";
import Icon from "../navbar/Icon";
import { dayLabel, duration, RunStatus, titleCase } from "../run-history/presentation";

export type Pane = "steps" | "history";
type Runs = FlowLibraryItem["runs"];

export function failing(flow: FlowLibraryItem) {
  return ["failed", "error"].includes(flow.runs[0]?.status);
}

export function passCount(runs: Runs) {
  return runs.filter((run) => run.status === "passed").length;
}

const typeIcons = {
  Browser: "browser",
  API: "api",
  Hybrid: "hybrid",
  Mobile: "mobile",
  External: "external",
} as const;

export function TestType({ flow }: { flow: FlowLibraryItem }) {
  return (
    <span className="fl-type" data-type={flow.type}>
      <Icon name={typeIcons[flow.type]} />
      {flow.type}
      {!flow.externalTestKey && (
        <span>
          · {flow.stepCount} {flow.stepCount === 1 ? "step" : "steps"}
        </span>
      )}
    </span>
  );
}

export function RunStrip({ runs }: { runs: Runs }) {
  return (
    <span className="fl-strip" aria-hidden="true">
      {runs
        .slice()
        .reverse()
        .map((run) => (
          <span
            key={run.id}
            data-status={run.status}
            title={[
              titleCase(run.status),
              dayLabel(run.createdAt) + " " + run.createdAt.slice(11, 16) + " UTC",
              duration(run.duration),
            ].join(" · ")}
          />
        ))}
    </span>
  );
}

type Props = {
  check?: React.ReactNode;
  flow: FlowLibraryItem;
  suiteId: string;
  onInspect: (pane: Pane) => void;
  onRun?: () => void;
};

export default function FlowRow({ check, flow, suiteId, onInspect, onRun }: Props) {
  const { name, runs, suites } = flow;
  const last = runs[0];
  const suite = suites.find((s) => s.id === suiteId) ?? suites[0];
  const passes = passCount(runs);
  return (
    <article className="fl-grid fl-row" data-status={last?.status}>
      <div className="project-row">{check}<div className="fl-name">
        <button onClick={() => onInspect(flow.externalTestKey ? "history" : "steps")} aria-haspopup="dialog">
          {name}
        </button>
        {suite && (
          <span className="fl-suite" title={suites.map((s) => s.name).join(" · ")}>
            <Icon name="suite" /> {suite.name}
            {suites.length > 1 && <small>+{suites.length - 1}</small>}
          </span>
        )}
        <ProjectBadge id={flow.projectId} />
      </div></div>
      <TestType flow={flow} />
      <span className="fl-steps">{flow.externalTestKey ? "—" : flow.stepCount}</span>
      {last ? (
        <>
          <button
            className="fl-track"
            aria-label={
              "View history for " + name + ", " + passes + " of " + runs.length + " passed, oldest to newest"
            }
            onClick={() => onInspect("history")}
            aria-haspopup="dialog"
          >
            <RunStrip runs={runs} />
            <span>
              {passes}/{runs.length}
            </span>
          </button>
          <button
            className="fl-latest"
            onClick={() => onInspect("history")}
            aria-haspopup="dialog"
            title={new Date(last.createdAt).toLocaleString()}
          >
            <RunStatus status={last.status} />
            <time dateTime={last.createdAt}>
              {dayLabel(last.createdAt)}
              {last.duration != null && <span> · {duration(last.duration)}</span>}
            </time>
          </button>
        </>
      ) : (
        <>
          <span className="fl-unused" aria-hidden="true">
            —
          </span>
          <span className="fl-latest">Never run</span>
        </>
      )}
      <div className="fl-end">
        {flow.externalTestKey ? (
          <Link className="rh-control" to="/dashboard/runs" search={{ flowId: flow.id, days: "all" }}>
            View runs
          </Link>
        ) : (
          onRun && (
            <button className="rh-control" onClick={onRun} aria-label={"Run " + name} aria-haspopup="dialog">
              <Icon name="run" /> Run
            </button>
          )
        )}
        <Icon name="next" />
      </div>
    </article>
  );
}
