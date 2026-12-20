import type { FailureClusterPage } from "@/lib/api";
import { titleCase } from "../run-history/presentation";

export type Cluster = FailureClusterPage["items"][number];
export type Member = { id: string; name: string | null; email: string };
export const priorities = ["critical", "high", "medium", "low"] as const;
export const views = ["unresolved", "open", "acknowledged", "resolved", "ignored", "all"] as const;
export type View = (typeof views)[number];

const paths = {
  unresolved: "M3 13 6 4h12l3 9v6a1 1 0 0 1-1 1H4q-1 0-1-1zm0 0h5l2 3h4l2-3h5",
  open: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7.5V13m0 3v.1",
  acknowledged: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3.5 2",
  resolved: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6",
  ignored: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM6 18 18 6",
  all: "M8 6h13M8 12h13M8 18h13M3 6h.3M3 12h.3M3 18h.3",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
  edit: "M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1z M14 6l4 4",
  link: "M10 14a5 5 0 0 1 0-7l3-3a5 5 0 1 1 7 7l-2 2M14 10a5 5 0 0 1 0 7l-3 3a5 5 0 1 1-7-7l2-2",
  back: "M4 12h16M11 5l-7 7 7 7",
  compare: "M3 6h17l-4-4M20 6l-4 4M21 18H4l4-4M4 18l4 4",
  repeat: "M3 11a9 9 0 1 1 3 8M3 5v6h6M12 7v5l4 2",
};

export function Mark({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function Priority({ value }: { value: Cluster["priority"] }) {
  const level = priorities.length - priorities.indexOf(value);
  return (
    <span className="fi-priority" data-priority={value}>
      <svg aria-hidden="true" width="15" height="16" viewBox="0 0 15 16" fill="currentColor">
        {[1, 2, 3, 4].map((n) => (
          <rect
            key={n}
            x={4 * n - 4}
            y={15 - n * 3.3}
            width="2.7"
            height={n * 3.3}
            rx=".65"
            opacity={n <= level ? 1 : 0.2}
          />
        ))}
      </svg>
      {titleCase(value)}
    </span>
  );
}

export function Owner({ id, members }: { id: string | null; members: Member[] }) {
  const member = id && members.find((m) => m.id === id);
  const name = member ? member.name || member.email : id ? "Unknown member" : "Unassigned";
  const initials = name
    .split(/[·@]/)[0]
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <span className="fi-owner" title={name}>
      <span className="fi-avatar" aria-hidden="true" data-color={member ? name.charCodeAt(0) % 5 : undefined}>
        {member ? initials : <Mark name="person" size={13} />}
      </span>
      <span>{name}</span>
    </span>
  );
}

export function categoryName(value: string) {
  return value === "real_regression" ? "Regression" : value === "flake" ? "Flaky test" : titleCase(value);
}

export function FailureStatus({ cluster }: { cluster: Cluster }) {
  const status = cluster.status as keyof NonNullable<FailureClusterPage["counts"]>;
  const reopened = status === "open" && !!cluster.reopenedAt;
  return (
    <span className="fi-status" data-status={status} title={reopened ? "Reopened after recurrence" : undefined}>
      <Mark name={reopened ? "repeat" : status} size={15} />
      {reopened ? "Reopened" : titleCase(status)}
    </span>
  );
}

export function dateTime(value: string) {
  const date = new Date(value);
  return date.toLocaleString(undefined, {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
