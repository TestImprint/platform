import type { ReleaseSummary } from "@/lib/release-api";
import { Glyph, titleCase } from "../run-history/presentation";

const paths = {
  release: "M12 2 3 7v10l9 5 9-5V7l-9-5Zm-9 5 9 5 9-5m-9 5v10M7.5 4.5l9 5v4",
  plan: "M8 5H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-3m-8-2h8v4H8zM8 14l2.5 2.5L16 11",
  eye: "M2 12C7 3 17 3 22 12 17 21 7 21 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  warning: "M12 8v5m0 3v.1M12 2 1.5 20h21L12 2Z",
  manual: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
};

export function SymbolIcon({ name, size = 17 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function StateLabel({ status }: { status: string }) {
  return (
    <span className="rl-state" data-state={status}>
      {titleCase(status)}
    </span>
  );
}

// The editor stores a target as a calendar date, independent of the viewer's time zone.
export function TargetDate({ value }: { value: string | null }) {
  if (!value) return <>No target date</>;
  return (
    <time dateTime={value.slice(0, 10)}>
      {new Date(value).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })}
    </time>
  );
}

export function compareTargets(a: ReleaseSummary, b: ReleaseSummary) {
  if (!a.targetDate || !b.targetDate) return Number(!a.targetDate) - Number(!b.targetDate);
  return a.targetDate.slice(0, 10).localeCompare(b.targetDate.slice(0, 10));
}

export function Verdict({ ready }: { ready: boolean }) {
  return (
    <span className="rl-verdict" data-ready={ready}>
      {ready ? (
        <>
          <Glyph name="check" circle />
          Ready for approval
        </>
      ) : (
        <>
          <SymbolIcon name="warning" />
          Evidence needed
        </>
      )}
    </span>
  );
}
