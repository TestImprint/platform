import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { ScheduleSummary } from "@/lib/api";
import { relativeTime } from "../dashboard-home";
import Icon from "../navbar/Icon";
import { Glyph, titleCase } from "../run-history/presentation";
import { useHostedRunner } from "../HostedUsage";
import { useScheduleTargets } from "./targets";

const marks = {
  edit: "m15 5 4 4M4 16 16.8 3.2a1.6 1.6 0 0 1 2.3 0l1.7 1.7a1.6 1.6 0 0 1 0 2.3L8 20l-5 1z",
  delete: "M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7",
  pause: "M8 5v14M16 5v14",
  repeat: "m16 2 4 4-4 4M20 6H8a5 5 0 0 0-5 5m5 11-4-4 4-4M4 18h12a5 5 0 0 0 5-5",
  next: "M4 12a8 8 0 1 1 8 8M12 7v5l3 2M2 16h6m-3-3 3 3-3 3",
};
function Mark({ name }: { name: keyof typeof marks }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "pause" ? 3 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={marks[name]} />
    </svg>
  );
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const displayTime = (iso: string) => dateFormat.format(new Date(iso));
const displayName = (s: ScheduleSummary) => s.name || s.suite.name;

function frequency(minutes: number) {
  if (minutes === 10080) return "Weekly";
  if (minutes === 1440) return "Daily";
  if (minutes === 60) return "Hourly";
  if (minutes % 1440 === 0) return `Every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return `Every ${minutes / 60} hours`;
  return `Every ${minutes} min`;
}

function due(iso: string) {
  const minutes = Math.ceil((Date.parse(iso) - Date.now()) / 60000);
  if (minutes <= 0) return "Due now";
  if (minutes < 60) return `Runs in ${minutes} min`;
  if (minutes >= 1440) return "Next · " + displayTime(iso);
  return `Runs in ${Math.floor(minutes / 60)}h${minutes % 60 ? " " + (minutes % 60) + "m" : ""}`;
}

const filters = ["All", "Active", "Paused"] as const;
export type StatusFilter = (typeof filters)[number];

export function ScheduleOverview({
  schedules,
  filter,
  onFilter,
}: {
  schedules: ScheduleSummary[];
  filter: StatusFilter;
  onFilter: (filter: StatusFilter) => void;
}) {
  // The API orders schedules by nextRunAt. Paused schedules retain their original timestamp.
  const active = schedules.filter((s) => s.active);
  const next = active[0];
  const counts = { All: schedules.length, Active: active.length, Paused: schedules.length - active.length };
  return (
    <div className="sc-overview">
      <div role="group" aria-label="Schedule status" className="sc-filters">
        {filters.map((status) => (
          <button
            key={status}
            type="button"
            aria-label={status}
            aria-pressed={filter === status}
            onClick={() => onFilter(status)}
          >
            {status === "All" ? (
              <Glyph name="calendar" />
            ) : status === "Active" ? (
              <Glyph name="pending" circle />
            ) : (
              <Mark name="pause" />
            )}
            {status} <strong>{counts[status]}</strong>
          </button>
        ))}
      </div>
      <div className="sc-upcoming">
        <Mark name="next" />
        <div>
          <span>
            Next run
            {next && (
              <time dateTime={next.nextRunAt} title={new Date(next.nextRunAt).toLocaleString()}>
                {Date.parse(next.nextRunAt) <= Date.now() ? "Due now" : displayTime(next.nextRunAt)}
              </time>
            )}
          </span>
          <strong title={next && displayName(next)}>{next ? displayName(next) : "All schedules paused"}</strong>
        </div>
      </div>
    </div>
  );
}

function safeTarget(value: string) {
  if (!value) return "Suite default";
  try {
    const url = new URL(value);
    return url.origin === "null" ? "Suite default" : url.origin + (url.pathname === "/" ? "" : url.pathname);
  } catch {
    return "Suite default";
  }
}

function ExecutionSettings({ schedule: s }: { schedule: ScheduleSummary }) {
  const runner = useHostedRunner();
  const profile = useScheduleTargets(s);
  const isPrivate = s.privateLocationId && s.privateLocationId !== runner.data?.managedLocationId;
  const browsers = profile.browsers.length ? profile.browsers : [s.browser];
  const location = isPrivate
    ? s.privateLocation?.name || "Private runner"
    : runner.hosted
      ? "TestImprint Cloud"
      : "Cloud Runner";

  return (
    <div className="sc-config">
      <h3>Execution settings</h3>
      {profile.loading ? (
        <p role="status">Loading suite settings…</p>
      ) : profile.unavailable ? (
        <p role="alert">Couldn’t verify the suite or its environments. Check the suite before running.</p>
      ) : (
        <dl>
          {profile.environments.length > 1 ? (
            <>
              <dt>Environments</dt>
              <dd>
                <div>
                  {profile.environments.map((env) => (
                    <div key={env.id}>
                      {env.name} · {safeTarget(env.baseUrl)}
                    </div>
                  ))}
                </div>
              </dd>
            </>
          ) : (
            <>
              <dt>Target</dt>
              <dd>
                {profile.environments.length
                  ? safeTarget(profile.environments[0].baseUrl)
                  : profile.target || safeTarget(s.targetUrl)}
              </dd>
              <dt>Environment</dt>
              <dd>{profile.environments[0]?.name || s.environment || "Suite default"}</dd>
            </>
          )}
          {!profile.runner && (
            <>
              <dt>{browsers.length > 1 ? "Browsers" : "Browser"}</dt>
              <dd>
                <Icon name="browser" />
                {browsers.map((b) => (b === "webkit" ? "WebKit" : titleCase(b))).join(", ")}
              </dd>
            </>
          )}
          <dt>Runner</dt>
          <dd>
            <Glyph name={isPrivate ? "private" : "cloud"} />
            {profile.runner || location}
          </dd>
          {s.webhookUrl !== undefined && (
            <>
              <dt>Webhook</dt>
              <dd>{s.webhookUrl ? "Configured" : "None"}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

function ScheduleDetails({ schedule: s }: { schedule: ScheduleSummary }) {
  const ready = Date.parse(s.nextRunAt) <= Date.now();
  return (
    <section className="sc-details" aria-label="Schedule details">
      <div className="sc-detail-head">
        <div className="sc-detail-title">
          <span className="sc-calendar">
            <Glyph name="calendar" />
          </span>
          <h2 className="font-display">{displayName(s)}</h2>
        </div>
        <div className="sc-timing">
          <div>
            <Mark name="repeat" />
            <span>Frequency</span>
            <strong>{frequency(s.intervalMinutes)}</strong>
          </div>
          <div>
            <Glyph name="pending" circle />
            <span>Last run</span>
            <strong>
              {s.lastRunAt ? (
                <time dateTime={s.lastRunAt} title={new Date(s.lastRunAt).toLocaleString()}>
                  {displayTime(s.lastRunAt)}
                </time>
              ) : (
                "Never"
              )}
            </strong>
          </div>
          <div className={s.active ? "sc-active" : "sc-paused"}>
            {s.active ? <Mark name="next" /> : <Mark name="pause" />}
            <span>Next run</span>
            <strong>
              {s.active ? (
                <time dateTime={s.nextRunAt} title={new Date(s.nextRunAt).toLocaleString()}>
                  {ready ? "Due now" : displayTime(s.nextRunAt)}
                </time>
              ) : (
                "Paused"
              )}
            </strong>
          </div>
        </div>
        {!s.active && (
          <p className="sc-resume-note">
            {ready ? (
              "Resuming may start a run immediately."
            ) : (
              <>
                Resume before <time dateTime={s.nextRunAt}>{displayTime(s.nextRunAt)}</time> to keep that start
                time.
              </>
            )}
          </p>
        )}
      </div>
      <ExecutionSettings schedule={s} />
      <footer>
        <Link to="/dashboard/suites/$id" params={{ id: s.suiteId }}>
          View suite <Glyph name="right" />
        </Link>
        <Link to="/dashboard/runs" search={{ triggerSource: "schedule", suiteId: s.suiteId, days: "all" }}>
          Suite run history <Glyph name="right" />
        </Link>
      </footer>
    </section>
  );
}

type Props = {
  schedules: ScheduleSummary[];
  filter: StatusFilter;
  search: string;
  onSearch: (value: string) => void;
  onClear: () => void;
  canManage: boolean;
  canSchedule: boolean;
  busy: boolean;
  onAction: (action: "pause" | "resume" | "edit" | "delete", schedule: ScheduleSummary) => void;
};

export function ScheduleList({
  schedules,
  filter,
  search,
  onSearch,
  onClear,
  canManage,
  canSchedule,
  busy,
  onAction,
}: Props) {
  const [selectedId, select] = useState("");
  const [sort, setSort] = useState("next");
  const layout = useRef<HTMLDivElement>(null);
  const [inline, setInline] = useState(false);
  useEffect(() => {
    // A narrow list uses disclosures instead of selecting a row for the sidebar.
    const observer = new ResizeObserver(([entry]) => setInline(entry.contentRect.width < 900));
    observer.observe(layout.current!);
    return () => observer.disconnect();
  }, []);
  const needle = search.trim().toLowerCase();
  const rows = schedules
    .filter(
      (s) =>
        (filter === "All" || s.active === (filter === "Active")) &&
        [s.name, s.suite.name].some((name) => name?.toLowerCase().includes(needle)),
    )
    .sort((a, b) => {
      if (sort === "name") return displayName(a).localeCompare(displayName(b));
      if (sort === "frequency") return a.intervalMinutes - b.intervalMinutes;
      if (sort === "last") return (b.lastRunAt || "").localeCompare(a.lastRunAt || "");
      return Number(b.active) - Number(a.active);
    });
  const selected = rows.find((s) => s.id === selectedId) ?? rows[0];
  return (
    <div className="sc-layout" ref={layout} data-inline={inline} data-empty={!selected}>
      <div className="sc-list">
        <div className="sc-tools">
          <label className="sc-search">
            <Glyph name="search" />
            <input
              type="search"
              aria-label="Search schedules or suites"
              placeholder="Search schedules or suites"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
            />
          </label>
          <label className="sc-sort">
            <Glyph name="sort" />
            <select aria-label="Sort schedules" value={sort} onChange={(event) => setSort(event.target.value)}>
              <option value="next">Next run</option>
              <option value="last">Last run</option>
              <option value="name">Name</option>
              <option value="frequency">Frequency</option>
            </select>
          </label>
        </div>
        {rows.length ? (
          <ul aria-label="Schedules" role="list">
            {rows.map((s) => {
              const current = inline ? s.id === selectedId : selected.id === s.id;
              return (
                <li key={s.id} data-current={current}>
                  <div className="sc-row">
                    <div className="sc-top">
                      <span className={s.active ? "sc-active" : "sc-paused"}>
                        {s.active ? "Active" : "Paused"}
                      </span>
                      <span>
                        <Mark name="repeat" />
                        {frequency(s.intervalMinutes)}
                      </span>
                      <time dateTime={s.active ? s.nextRunAt : (s.lastRunAt ?? undefined)}>
                        {s.active
                          ? due(s.nextRunAt)
                          : s.lastRunAt
                            ? "Last run · " + relativeTime(s.lastRunAt)
                            : "Never run"}
                      </time>
                    </div>
                    <div className="sc-main">
                      <div>
                        <h3>
                          <button
                            type="button"
                            aria-pressed={inline ? undefined : current}
                            aria-expanded={inline ? current : undefined}
                            onClick={() => select(inline && current ? "" : s.id)}
                          >
                            {displayName(s)}
                            <Icon name="next" />
                          </button>
                        </h3>
                        <Link to="/dashboard/suites/$id" params={{ id: s.suiteId }}>
                          <Icon name="suite" />
                          {s.suite.name}
                        </Link>
                      </div>
                      {canManage && (
                        <div className="sc-actions">
                          {canSchedule && (
                            <>
                              <button
                                className="sc-button sc-toggle"
                                type="button"
                                disabled={busy}
                                onClick={() => onAction(s.active ? "pause" : "resume", s)}
                              >
                                {s.active ? <Mark name="pause" /> : <Icon name="run" />}
                                {s.active ? "Pause" : "Resume"}
                              </button>
                              <button
                                className="sc-tool"
                                type="button"
                                aria-label="Edit schedule"
                                title="Edit schedule"
                                disabled={busy}
                                onClick={() => onAction("edit", s)}
                              >
                                <Mark name="edit" />
                              </button>
                            </>
                          )}
                          <button
                            className="sc-tool sc-delete"
                            type="button"
                            aria-label="Delete schedule"
                            title="Delete schedule"
                            disabled={busy}
                            onClick={() => onAction("delete", s)}
                          >
                            <Mark name="delete" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                  {inline && current && <ScheduleDetails schedule={s} />}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="sc-empty">
            <h2 className="font-display">No matching schedules</h2>
            <button className="sc-button" type="button" onClick={onClear}>
              Clear filters
            </button>
          </div>
        )}
      </div>
      {selected && !inline && (
        <aside>
          <ScheduleDetails schedule={selected} />
        </aside>
      )}
    </div>
  );
}
