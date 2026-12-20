import { lazy, Suspense } from "react";
import { completedOutcomes, type RunHistoryData, type RunHistoryFilters, type RunHistoryRow } from "@/lib/run-history";
import Icon from "../navbar/Icon";
import { dayLabel, duration, flowName, Glyph, shortId, StatusIcon, titleCase } from "./presentation";

const RunAnalyticsCharts = lazy(() => import("../RunAnalyticsCharts"));

type Props = {
  data: RunHistoryData;
  days: NonNullable<RunHistoryFilters["days"]>;
  trends: boolean;
  highlighted?: string;
  highlight: (id?: string) => void;
  inspect: (run: RunHistoryRow) => void;
};

export default function RunOverview({ data, days, trends, highlighted, highlight, inspect }: Props) {
  const { counts, avgDuration, recent } = data;
  const { passed, finished, passRate } = completedOutcomes(counts);
  const groups = new Map<string, RunHistoryRow[]>();
  for (const run of [...recent].reverse()) {
    const date = run.createdAt.slice(0, 10);
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date)!.push(run);
  }

  return (
    <section className="rh-overview" aria-label="Run summary across all statuses">
      <div className="rh-summary">
        <div className="rh-stat" title="Passed runs divided by all passed, failed and errored runs">
          <h2>Pass rate</h2>
          <strong>{passRate}</strong>
          <small>{finished ? `${passed} of ${finished} passed` : "No completed runs"}</small>
        </div>
        <div className="rh-stat">
          <h2>Avg. duration</h2>
          <strong>{duration(avgDuration)}</strong>
          <small>Completed runs</small>
        </div>
        <div className="rh-sequence">
          <div className="rh-line">
            <h2>
              {recent.length ? `Latest ${recent.length} run${recent.length === 1 ? "" : "s"}` : "Recent runs"}
            </h2>
            {recent.length > 1 && (
              <small className="rh-inline">
                Oldest <Glyph name="right" /> Newest
              </small>
            )}
          </div>
          <div className="rh-track" data-crowded={groups.size > 7}>
            {Array.from(groups, ([date, runs]) => (
              <div key={date} className="rh-day" style={{ flex: runs.length }}>
                <div className="rh-tiles">
                  {runs.map((run) => {
                    const label = [
                      shortId(run.id),
                      flowName(run),
                      titleCase(run.status),
                      dayLabel(date) + " " + run.createdAt.slice(11, 19) + " UTC",
                    ].join(" · ");
                    return (
                      <button
                        key={run.id}
                        className="rh-tile"
                        data-status={run.status}
                        data-highlight={highlighted === run.id}
                        aria-label={label}
                        title={label}
                        onClick={() => inspect(run)}
                        onMouseEnter={() => highlight(run.id)}
                        onMouseLeave={() => highlight()}
                      >
                        {run.status === "passed" ? (
                          <Glyph name="check" />
                        ) : run.status === "failed" ? (
                          <Icon name="close" />
                        ) : (
                          <StatusIcon status={run.status} />
                        )}
                      </button>
                    );
                  })}
                </div>
                <small>{dayLabel(date)}</small>
              </div>
            ))}
            {!recent.length && <small>No activity in this selection</small>}
          </div>
        </div>
      </div>
      {trends && (
        <div id="rh-trends" className="rh-trends">
          {days === "all" ? (
            <p>Choose 7, 30 or 90 days to see daily trends.</p>
          ) : (
            <Suspense fallback={<p>Loading trends…</p>}>
              <RunAnalyticsCharts days={days} today={data.today} buckets={data.buckets} />
            </Suspense>
          )}
        </div>
      )}
    </section>
  );
}
