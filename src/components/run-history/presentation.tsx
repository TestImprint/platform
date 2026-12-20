import type { RunHistoryRow } from "@/lib/run-history";

const paths = {
  calendar: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4",
  trends: "M3 3v17h18M6 14l5-5 4 3 6-7",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
  filter: "M3 7h8m4 0h6M3 17h3m4 0h11M15 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM10 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  passed: "m7.8 12 2.9 2.9L16.5 9",
  failed: "m9 9 6 6m0-6-6 6",
  running: "M20.9 13.3A9 9 0 1 1 10.8 3.1M15 3.5l.45.2M18.6 6l.3.35M20.6 9.3l.1.3",
  pending: "M12 7v5l3 1.8",
  error: "M12 7v6m0 3v.2",
  skipped: "M8 12h8",
  check: "m5 12 5 5 9-10",
  cloud: "M7 19a5.5 5.5 0 1 1 .7-11A7 7 0 0 1 21 11a4.1 4.1 0 0 1-2 8z",
  private: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
  external: "M4 16v4h16v-4M12 3v12m-5-5 5 5 5-5",
  right: "M3 12h18m-5-5 5 5-5 5",
  desc: "M12 3v17m-6-6 6 6 6-6",
  asc: "M12 21V4m-6 6 6-6 6 6",
  sort: "m8 8 4-4 4 4M8 16l4 4 4-4",
};

export function Glyph({ name, circle = false }: { name: keyof typeof paths; circle?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {circle && <circle cx="12" cy="12" r="9" />}
      <path d={paths[name]} />
    </svg>
  );
}

export function StatusIcon({ status }: { status: string }) {
  switch (status) {
    case "running":
    case "preparing":
      return <Glyph name="running" />;
    case "passed":
    case "pending":
    case "failed":
    case "error":
      return <Glyph name={status} circle />;
    default:
      return <Glyph name="skipped" circle />;
  }
}

export function RunStatus({ status }: { status: string }) {
  return (
    <span className="rh-status" data-status={status}>
      <StatusIcon status={status} />
      {titleCase(status)}
    </span>
  );
}

export function titleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

export const shortId = (id: string) => "#" + id.slice(-8);
export const flowName = (row: RunHistoryRow) => row.flow?.name || "Unknown flow";

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export const dayLabel = (value: string) => day.format(new Date(value));

export function Created({ value }: { value: string }) {
  return (
    <time className="rh-created" dateTime={value} title={new Date(value).toLocaleString()}>
      {dayLabel(value)} <span className="rh-mono">{value.slice(11, 19)}</span>
    </time>
  );
}

export function duration(ms: number | null) {
  if (ms === null) return "—";
  if (ms > 0 && ms < 100) return Math.round(ms) + "ms";
  if (ms < 59_950) return (ms / 1000).toFixed(1) + "s";
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}

export function activeRun(status: string) {
  return status === "running" || status === "pending" || status === "preparing";
}
