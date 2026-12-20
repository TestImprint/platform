import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { completedOutcomes, type RunHistoryData } from "@/lib/run-history";
import Icon from "../navbar/Icon";
import { dayLabel, duration, Glyph } from "../run-history/presentation";
import { activityBars, axisStep, type Period } from "./activity";

const outcomes = [
  { key: "passed", label: "Passed" },
  { key: "failed", label: "Failed" },
  { key: "error", label: "Errors" },
] as const;

type Summary = ReturnType<typeof completedOutcomes>;
type Props = {
  data?: RunHistoryData;
  isError: boolean;
  days: Period;
  setDays: (days: Period) => void;
};

function Breakdown({ summary, days }: { summary: Summary; days: Period }) {
  const { finished, passRate } = summary;
  return (
    <div className="db-breakdown">
      <div className="db-ring" title="Passed runs divided by all passed, failed and errored runs">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          {outcomes.map(({ key }, i) => {
            if (!summary[key]) return null;
            const share = (summary[key] * 100) / finished;
            const before = outcomes.slice(0, i).reduce((n, part) => n + summary[part.key], 0);
            const gap = summary[key] === finished ? 0 : Math.min(0.7, share * 0.15);
            return (
              <circle
                key={key}
                data-outcome={key}
                cx="60"
                cy="60"
                r="54"
                fill="none"
                stroke="var(--segment)"
                strokeWidth="10"
                pathLength="100"
                strokeDasharray={share - gap + " 100"}
                strokeDashoffset={-(before * 100) / finished - gap / 2}
              />
            );
          })}
        </svg>
        <div>
          <strong>{passRate}</strong>
          <span>Pass rate</span>
        </div>
      </div>
      <div className="db-legend">
        {outcomes.map(({ key, label }) => (
          <Link
            key={key}
            data-outcome={key}
            to="/dashboard/runs"
            search={{ status: key, days }}
            aria-label={"View " + summary[key] + " " + key + " runs"}
          >
            <i /> {label} <strong>{summary[key].toLocaleString()}</strong>
            <Icon name="next" />
          </Link>
        ))}
      </div>
    </div>
  );
}

const axisNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function OutcomesChart({ data, days }: { data: RunHistoryData; days: Period }) {
  const bars = activityBars(data, days);
  const step = axisStep(Math.max(...bars.map(({ total }) => total)));
  const [active, setActive] = useState<number>();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const last = bars.length - 1;
  const title = days === 90 ? "Weekly results" : "Daily results";
  return (
    <div
      className="db-plot"
      role="group"
      aria-label={title + " in UTC. Use left and right arrows to inspect a period."}
      onMouseLeave={() => setActive(undefined)}
      onBlur={() => setActive(undefined)}
    >
      {[0, 1, 2, 3].map((n) => (
        <div className="db-rule" key={n} style={{ bottom: (n * 100) / 3 + "%" }} aria-hidden="true">
          <span>{axisNumber.format(n * step)}</span>
        </div>
      ))}
      {bars.map((bar, i) => {
        const date = dayLabel(bar.start) + (bar.end !== bar.start ? " – " + dayLabel(bar.end) : "");
        const label =
          date + " UTC, " + outcomes.map(({ key, label }) => bar[key] + " " + label.toLowerCase()).join(", ");
        const showDate = days === 7 || i === last || (days === 30 ? i % 5 === 0 : i % 2 === 0);
        return (
          <button
            key={bar.start}
            className="db-bar"
            aria-label={label}
            data-active={i === active}
            ref={(button) => {
              buttons.current[i] = button;
            }}
            tabIndex={i === (active ?? 0) ? 0 : -1}
            onMouseEnter={() => setActive(i)}
            onClick={() => setActive(i)}
            onFocus={() => setActive(i)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setActive(undefined);
              const target = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: last }[event.key];
              if (target != null) {
                event.preventDefault();
                buttons.current[target]?.focus();
              }
            }}
          >
            <span className="db-stack" style={{ height: (100 * bar.total) / (step * 3) + "%" }}>
              {outcomes.map(
                ({ key }) => bar[key] > 0 && <span key={key} data-outcome={key} style={{ flex: bar[key] }} />,
              )}
            </span>
            {showDate && (
              <span
                className="db-tick"
                aria-hidden="true"
                data-thin={days === 30 ? i % 10 !== 0 && i !== last : days === 90 ? i % 4 !== 0 : i % 2 !== 0}
              >
                {dayLabel(bar.start)}
              </span>
            )}
            {active === i && (
              <span
                className="db-tooltip"
                aria-hidden="true"
                data-edge={i / last < 0.34 ? "start" : i / last > 0.66 ? "end" : undefined}
              >
                <strong>{date} · UTC</strong>
                {outcomes.map(({ key, label }) => (
                  <span key={key} data-outcome={key}>
                    <i />
                    {label}
                    <b>{bar[key]}</b>
                  </span>
                ))}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export default function RunActivity({ data, isError, days, setDays }: Props) {
  const summary = data && completedOutcomes(data.counts);
  return (
    <section className="db-activity" aria-labelledby="db-activity-title">
      <header className="db-line">
        <h2 id="db-activity-title">Run activity</h2>
        {data && summary && summary.finished > 0 && (
          <div className="db-stats">
            <span>
              <strong>{summary.finished.toLocaleString()}</strong> completed
            </span>
            {data.avgDuration != null && (
              <span>
                <strong>{duration(data.avgDuration)}</strong> avg. duration
              </span>
            )}
            <span>{days === 90 ? "Weekly" : "Daily"} · UTC</span>
          </div>
        )}
        <label className="db-control db-period">
          <Glyph name="calendar" /> Last {days} days <Icon name="down" />
          <select
            value={days}
            aria-label="Date range"
            onChange={(e) => setDays(Number(e.target.value) as Period)}
          >
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                Last {n} days
              </option>
            ))}
          </select>
        </label>
      </header>
      {isError && (
        <p className="db-error" role="alert">
          {data
            ? "Couldn’t refresh run activity. Showing the last available results."
            : "Run activity is unavailable. Refresh the dashboard to retry."}
        </p>
      )}
      {data && summary ? (
        summary.finished > 0 ? (
          <div className="db-visual">
            <Breakdown summary={summary} days={days} />
            <OutcomesChart key={days + data.today} data={data} days={days} />
          </div>
        ) : (
          <p className="db-empty">
            No completed runs in the last {days} days. Pass rate and duration appear when results are available.
          </p>
        )
      ) : (
        !isError && (
          <p className="db-empty" role="status">
            Loading run activity…
          </p>
        )
      )}
    </section>
  );
}
