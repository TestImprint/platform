import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  planningQuery,
  type PlanSummary,
  type Readiness,
  type ReleaseDetail,
  type ReleaseSummary,
} from "@/lib/release-api";
import Icon from "../navbar/Icon";
import { Glyph, titleCase } from "../run-history/presentation";
import { StateLabel, SymbolIcon, TargetDate, Verdict } from "./releaseUi";
import { securityStatus } from "./ReleaseSecurity";

const results = ["passed", "failed", "blocked", "stale", "retest", "pending", "untested", "skipped"] as const;

export function CaseResults({ data }: { data: Readiness }) {
  const { total, passed } = data;
  const visible = results.filter((key) => data[key] > 0);
  const percent = (total ? passed / total : 0).toLocaleString(undefined, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  return (
    <section className="rl-cases">
      <h3>
        Test cases <span>{total}</span>
      </h3>
      {total === 0 ? (
        <p>No cases selected. Add cases to a test plan to start collecting results.</p>
      ) : (
        <div className="rl-breakdown">
          <div className="rl-ring">
            <svg aria-hidden="true" viewBox="0 0 120 120" fill="none" strokeWidth="10">
              {visible.map((key, index) => {
                const start =
                  (visible.slice(0, index).reduce((sum, item) => sum + data[item], 0) * 100) / total;
                const share = (data[key] * 100) / total;
                const gap = visible.length === 1 ? 0 : Math.min(0.7, share * 0.15);
                return (
                  <circle
                    key={key}
                    data-result={key}
                    cx="60"
                    cy="60"
                    r="54"
                    pathLength="100"
                    stroke="var(--tone)"
                    strokeDasharray={share - gap + " 100"}
                    strokeDashoffset={-start - gap / 2}
                  />
                );
              })}
            </svg>
            <strong>{percent}</strong>Passed
          </div>
          <ul className="rl-legend">
            {visible.map((key) => (
              <li key={key} data-result={key}>
                {titleCase(key)}
                <strong>{data[key]}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PlanProgress({ plans }: { plans: PlanSummary[] }) {
  const current = plans.filter((plan) => plan.status !== "archived");
  return (
    <section className="rl-progress" id="rl-plan-summary">
      <h3>
        Current plans <span>{current.length}</span>
        {current.length > 0 && <small>Cases passed</small>}
      </h3>
      {!current.length ? (
        <p>No current test plans.</p>
      ) : (
        <ul>
          {current.map((plan) => {
            const counts = plan.readiness;
            return (
              <li key={plan.id}>
                <Link to="/dashboard/test-plans/$id" params={{ id: plan.id }}>
                  <span title={plan.name}>{plan.name}</span>
                  <strong>{counts?.total ? counts.passed + " / " + counts.total : "No cases"}</strong>
                  <div className="rl-track" aria-hidden="true">
                    <i style={{ width: counts?.total ? (counts.passed * 100) / counts.total + "%" : "0%" }} />
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function RequirementProgress({
  release,
  preview = false,
}: {
  release: ReleaseDetail;
  preview?: boolean;
}) {
  const requirements = release.requirements;
  const counts = new Map<string, number>();
  for (const item of requirements) {
    const status = item.coverage.status;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const passed = counts.get("passed") ?? 0;
  const ordered = [...counts.keys()].sort((a, b) =>
    a === "passed" ? -1 : b === "passed" ? 1 : a.localeCompare(b),
  );
  return (
    <section className="rl-requirements" id="rl-coverage-summary">
      {preview && (
        <h3>
          Active requirements <span>{requirements.length}</span>
        </h3>
      )}
      {!requirements.length ? (
        <p>No active requirements.</p>
      ) : (
        <>
          <div className="rl-passing">
            <strong>{passed}</strong> / {requirements.length} passed
          </div>
          <div className="rl-segments" aria-hidden="true">
            {ordered.map((status) => (
              <i key={status} data-result={status} style={{ flex: counts.get(status) }} />
            ))}
          </div>
          <p>
            {passed === requirements.length
              ? "All active requirements passed."
              : ordered
                  .filter((status) => status !== "passed")
                  .map((status) => counts.get(status) + " " + status)
                  .join(" · ")}
          </p>
          {preview && (
            <Link
              className="rl-link"
              to="/dashboard/releases/$id"
              params={{ id: release.id }}
              hash="requirements"
            >
              Review requirements <Glyph name="right" />
            </Link>
          )}
        </>
      )}
    </section>
  );
}

export default function ReleaseOverview({
  releases,
  selected,
  select,
}: {
  releases: ReleaseSummary[];
  selected: ReleaseSummary;
  select: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { data, error, isLoading, refetch } = useQuery({
    ...planningQuery<ReleaseDetail>(`/api/releases/${encodeURIComponent(selected.id)}`),
    retry: 1,
  });
  const release = data ?? selected;
  const locked = ["released", "archived"].includes(release.status);
  return (
    <section className="rl-overview" aria-label="Release readiness">
      <div className="rl-overview-head">
        <div className="rl-release-title">
          <span className="rl-release-icon">
            <SymbolIcon name="release" size={22} />
          </span>
          <label className="rl-picker" title={release.name}>
            <span>{release.name}</span>
            <Icon name="down" />
            <select
              aria-label="Select release"
              value={selected.id}
              onChange={(event) => select(event.target.value)}
            >
              {releases.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <StateLabel status={release.status} />
        </div>
        <span className="rl-target">
          <Glyph name="calendar" />
          {release.targetDate && "Target "}
          <TargetDate value={release.targetDate} />
        </span>
        {data && !error && !locked && <Verdict ready={data.readiness.ready} />}
        <Link className="rl-link rl-view" to="/dashboard/releases/$id" params={{ id: selected.id }}>
          View release <Glyph name="right" />
        </Link>
      </div>
      <div>
        {data?.securityGate && !error && (
          <Link className="rl-link rl-security-preview" to="/dashboard/releases/$id" params={{ id: data.id }} hash="security">
            Security · {securityStatus[data.securityGate.status]} <Glyph name="right" />
          </Link>
        )}
        {isLoading && (
          <p className="rl-message" role="status">
            Loading release readiness…
          </p>
        )}
        {error ? (
          <p role="alert" className="rl-message">
            Couldn’t load current evidence.{" "}
            <button type="button" onClick={() => void refetch()}>
              Retry
            </button>
          </p>
        ) : (
          data && (
            <div className="rl-summary" data-expanded={expanded}>
              <CaseResults data={data.readiness} />
              <button
                className="rl-collapse"
                type="button"
                aria-controls="rl-plan-summary rl-coverage-summary"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                Plans and requirements <Icon name="down" />
              </button>
              <PlanProgress plans={data.plans} />
              <RequirementProgress release={data} preview />
            </div>
          )
        )}
      </div>
    </section>
  );
}
