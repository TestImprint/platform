import { can } from "@/lib/permissions";
import { lazy, Suspense } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { PlatformTab } from "@/routes/dashboard/platform";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import RouteLoader from "../RouteLoader";
import { LabNotice, LabTabs } from "../testing-lab/LabUI";
import WorkspacePage from "../WorkspacePage";
import Icon from "../navbar/Icon";
import { Glyph, titleCase } from "../run-history/presentation";
import "../testing-lab/laboratory.css";
import "./workbench.css";
const QualityLab = lazy(() => import("../quality-lab/QualityLab"));
const PlatformOps = lazy(() => import("../platform-ops/PlatformOps"));
const BrowserCloud = lazy(() => import("../browser-cloud/BrowserCloudSettings"));
const DataStreams = lazy(() => import("./DataStreamsLab"));
const tabs = [
  { value: "health", label: "Health & recovery" },
  { value: "data", label: "Database & realtime" },
  { value: "quality", label: "Deep quality" },
  { value: "operations", label: "Git & operations" },
  { value: "cloud", label: "BrowserStack & cloud" },
] as const;
type Health = {
  checkedAt: string;
  ready: boolean;
  workerEnabled: boolean;
  items: Array<{ id: string; name: string; state: string; message: string; href: string }>;
  runs: Record<string, number>;
  deliveries: Record<string, number>;
  connectors: Array<{ id: string; name: string; status: string; active: boolean }>;
  devices: Array<{ id: string; name: string; status: string; enabled: boolean }>;
  latestFailures: Array<{ id: string; flow: { name: string }; finishedAt?: string }>;
};
function Totals({ label, counts }: { label: string; counts: Record<string, number> }) {
  const rows = Object.entries(counts)
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((sum, [, value]) => sum + value, 0);
  return (
    <div className="health-totals">
      <div className="health-row">
        <h3>{label}</h3>
        <strong className="work-tally">{total.toLocaleString()}</strong>
      </div>
      {total > 0 && (
        <>
          <div className="health-bar" aria-hidden="true">
            {rows.map(([state, value]) => (
              <span data-state={state} key={state} style={{ flexGrow: value }} />
            ))}
          </div>
          <dl>
            {rows.map(([state, value]) => (
              <div key={state} data-state={state}>
                <dt>{titleCase(state)}</dt>
                <dd>{value.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}

const actions = [
  ["execution-claims", "Reconcile expired run claims"],
  ["data-jobs", "Reconcile data checks"],
  ["device-leases", "Reconcile device leases"],
] as const;

function HealthConsole() {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const headers = { "X-Workspace": workspace?.id ?? "" };
  const admin = can(workspace, "operations:manage");
  const client = useQueryClient();
  const key = ["platform", "health", workspace?.id];
  const health = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchJson<Health>("/api/platform-workbench/health", { headers, signal }),
    refetchInterval: 10_000,
  });
  const recovery = useMutation({
    mutationFn: (action: string) =>
      fetchJson("/api/platform-workbench/recover", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
  const data = health.data;
  const targets = [
    ...(data?.connectors ?? []).map((item) => ({ ...item, kind: "Private connector", enabled: item.active })),
    ...(data?.devices ?? []).map((item) => ({ ...item, kind: "Device" })),
  ];
  return (
    <div className="health-layout">
      {(health.error || recovery.error) && (
        <LabNotice error>
          {health.error?.message || recovery.error?.message} Check your connection and try again.
        </LabNotice>
      )}
      <section className="work-panel health-checks">
        <header className="health-row">
          <h2 className="work-heading">System checks</h2>
          {data && !health.isError && (
            <span className="health-state" data-state={data.ready ? "healthy" : "attention"}>
              {data.ready ? "Checks healthy" : "Attention required"}
            </span>
          )}
          <button className="work-control" disabled={health.isFetching} onClick={() => void health.refetch()}>
            <Icon name="refresh" />
            Refresh checks
          </button>
        </header>
        {health.isPending && <p role="status">Checking platform…</p>}
        {data?.items.map((item) => (
          <a className="health-check" key={item.id} href={item.href} data-state={item.state}>
            <Glyph
              circle
              name={item.state === "healthy" ? "passed" : item.state === "optional" ? "skipped" : "error"}
            />
            <div>
              <h3>{item.name}</h3>
              <p>{item.message}</p>
            </div>
            <span>{titleCase(item.state)}</span>
            <Icon name="next" />
          </a>
        ))}
        {data && (
          <p className="health-time">
            Checked <time dateTime={data.checkedAt}>{new Date(data.checkedAt).toLocaleTimeString()}</time> ·
            Updates every 10 seconds
          </p>
        )}
      </section>
      {data && (
        <>
          <section className="work-panel health-activity">
            <h2 className="work-heading">Execution and delivery</h2>
            <Totals label="Runs" counts={data.runs} />
            <Totals label="Integration deliveries" counts={data.deliveries} />
            <p className="health-row">
              <Glyph name="cloud" />
              Cloud worker {data.workerEnabled ? "enabled" : "disabled"}
            </p>
            <a className="work-link" href="/dashboard/runs">
              View runs <Glyph name="right" />
            </a>
          </section>
          <section className="work-panel health-sub">
            <div className="health-row">
              <h2 className="work-heading">Recent execution errors</h2>
              <span className="work-count">{data.latestFailures.length}</span>
            </div>
            {data.latestFailures.map((item) => (
              <a key={item.id} className="health-row" href={"/dashboard/runs/" + item.id}>
                <Glyph name="error" circle />
                <strong>{item.flow.name}</strong>
                {item.finishedAt && (
                  <time dateTime={item.finishedAt}>{new Date(item.finishedAt).toLocaleString()}</time>
                )}
                <Icon name="next" />
              </a>
            ))}
            {!data.latestFailures.length && <p>No execution errors in this workspace.</p>}
          </section>
          <section className="work-panel health-sub">
            <div className="health-row">
              <h2 className="work-heading">Connected execution targets</h2>
              <span className="work-count">{targets.length}</span>
            </div>
            {targets.map((item) => (
              <div key={item.kind + item.id} className="health-row">
                <Icon name={item.kind === "Device" ? "mobile" : "browser"} />
                <strong>{item.name}</strong>
                <span>
                  {item.kind} · {item.enabled ? titleCase(item.status) : "Disabled"}
                </span>
              </div>
            ))}
            {!targets.length && <p>No private connectors or devices configured.</p>}
            <footer className="health-row">
              <a className="work-link" href="/dashboard/locations">
                Locations <Glyph name="right" />
              </a>
              <a className="work-link" href="/dashboard/device-lab">
                Open Device Lab <Glyph name="right" />
              </a>
            </footer>
          </section>
        </>
      )}
      {admin && (
        <section className="work-panel health-recover">
          <h2 className="work-heading">Recovery tools</h2>
          <div className="health-row">
            {actions.map(([value, label]) => (
              <button
                key={value}
                className="work-control"
                disabled={recovery.isPending}
                onClick={() => recovery.mutate(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {recovery.isSuccess && <p role="status">Reconciliation complete. Check the updated status above.</p>}
        </section>
      )}
    </div>
  );
}

export default function PlatformWorkbench({ tab }: { tab: PlatformTab }) {
  const navigate = useNavigate();
  return (
    <WorkspacePage
      title="Platform Workbench"
      guide="platform-workbench"
      guideLabel="Workbench guide"
      className="lab-page"
    >
      <LabTabs
        primary
        value={tab}
        onChange={(value) => void navigate({ to: "/dashboard/platform", search: { tab: value } })}
        items={tabs}
        label="Platform workspaces"
      />
      <div className="lab-content">
        <Suspense fallback={<RouteLoader />}>
          {tab === "health" ? (
            <HealthConsole />
          ) : tab === "data" ? (
            <DataStreams />
          ) : tab === "quality" ? (
            <QualityLab />
          ) : tab === "operations" ? (
            <PlatformOps />
          ) : (
            <BrowserCloud />
          )}
        </Suspense>
      </div>
    </WorkspacePage>
  );
}
