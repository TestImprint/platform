import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";

type Allowance = {
  managedLocationId: string | null;
  month: string;
  monthlyLimitMs: number;
  reservedMs: number;
  usedMs: number;
  active: number;
  maxConcurrent: number;
  maxRunMs: number;
};

export function useHostedRunner() {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace?.id;
  const hosted = !!user?.hosted;
  const { data, isError } = useQuery({
    queryKey: ["hosted-usage", workspace],
    enabled: hosted && !!workspace,
    queryFn: () => fetchJson<Allowance>("/api/hosted/usage", { headers: { "X-Workspace": workspace! } }),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 1,
  });
  const assigned = !!data?.managedLocationId;
  const spent = !!data && data.usedMs + data.reservedMs >= data.monthlyLimitMs;
  return {
    hosted, data, isError,
    canDefault: !hosted || (assigned && !spent && !isError),
    label: !hosted ? "Cloud Runner" : !assigned || isError ? "Choose a private runner"
      : spent ? "Hosted minutes unavailable" : "TestImprint Cloud",
  };
}

function minutes(ms: number) {
  return ms > 0 && ms < 6000 ? "<0.1" : Number((ms / 60_000).toFixed(1)).toLocaleString();
}

export function HostedUsage() {
  const { data, isError } = useHostedRunner();
  return (
    <section className="db-invite flex flex-wrap items-center justify-between gap-4" aria-label="Hosted runner usage">
      <div className="min-w-0 flex-1 basis-64">
        <h2>TestImprint Cloud · Private beta</h2>
        {isError ? <p role="alert">Unable to load runner usage. Try again shortly.</p> : !data ? (
          <p role="status">Loading runner usage…</p>
        ) : data.managedLocationId ? (
          <p className="mt-1">Chromium · {data.active} of {data.maxConcurrent} active · {minutes(data.maxRunMs)} min per run · Resets monthly in UTC</p>
        ) : (
          <p className="mt-1">Connect a private runner to run tests. Hosted Chromium is available by invitation.</p>
        )}
      </div>
      {data?.managedLocationId ? (
        <div className="min-w-0 flex-1 basis-56 sm:max-w-80">
          <div className="flex flex-wrap justify-between gap-1 text-xs">
            <strong>{minutes(data.usedMs)} of {minutes(data.monthlyLimitMs)} min used</strong>
            <span>{minutes(data.reservedMs)} reserved</span>
          </div>
          <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-[var(--workspace-border)]" aria-hidden>
            <span className="bg-[var(--workspace-accent)]" style={{ width: (100 * data.usedMs / data.monthlyLimitMs) + "%" }} />
            <span className="bg-[var(--workspace-accent)] opacity-40" style={{ width: (100 * data.reservedMs / data.monthlyLimitMs) + "%" }} />
          </div>
        </div>
      ) : <Link to="/dashboard/locations" className="db-link">Runner locations →</Link>}
    </section>
  );
}
