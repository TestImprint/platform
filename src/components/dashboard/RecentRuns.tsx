import { Link } from "@tanstack/react-router";
import type { RunHistoryRow } from "@/lib/run-history";
import Icon from "../navbar/Icon";
import {
  dayLabel,
  duration,
  flowName,
  Glyph,
  shortId,
  StatusIcon,
  titleCase,
} from "../run-history/presentation";
import type { Period } from "./activity";

export default function RecentRuns({ recent, days }: { recent: RunHistoryRow[]; days: Period }) {
  return (
    <section className="db-recent" aria-labelledby="db-recent-title">
      <header className="db-line">
        <h2 id="db-recent-title">Recent runs</h2>
        <small className="db-utc">UTC</small>
        <Link to="/dashboard/runs" search={{ days }} className="db-link">
          View all runs <Glyph name="right" />
        </Link>
      </header>
      <div className="db-rows">
        <div className="db-run db-columns" aria-hidden="true">
          <span>Status</span>
          <span>Test</span>
          <span>Duration</span>
          <span>Created (UTC)</span>
        </div>
        {recent.slice(0, 6).map((run) => (
          <Link
            className="db-run"
            key={run.id}
            to="/dashboard/runs/$id"
            params={{ id: run.id }}
            aria-label={flowName(run)}
            aria-describedby={"db-meta-" + run.id}
            data-status={run.status}
          >
            <span className="db-status">
              <StatusIcon status={run.status} /> {titleCase(run.status)}
            </span>
            <div className="db-test">
              <strong>{flowName(run)}</strong>
              <span id={"db-meta-" + run.id}>
                <span className="sr-only">
                  {titleCase(run.status)}, {duration(run.duration)}, {run.createdAt}{" "}
                </span>
                <span className="db-id">{shortId(run.id)}</span>
                {run.environment}
                {(run.executionMode === "external" || run.browser) && (
                  <span className="db-browser">
                    {run.environment && " · "}
                    {run.executionMode === "external" ? "External" : run.browser}
                  </span>
                )}
              </span>
            </div>
            <span className="db-duration">{duration(run.duration)}</span>
            <time dateTime={run.createdAt} title={new Date(run.createdAt).toLocaleString()}>
              {dayLabel(run.createdAt)} <span>{run.createdAt.slice(11, 16)}</span>
            </time>
            <Icon name="next" />
          </Link>
        ))}
      </div>
    </section>
  );
}
