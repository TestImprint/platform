export const lanes = ["Backlog", "In progress", "In review", "Done"] as const;
export const widgets = [
  "Case library",
  "Work queue",
  "Plan assignments",
  "Releases",
  "Recent runs",
  "Upcoming deadlines",
] as const;
export type Widget = { name: (typeof widgets)[number]; width: 1 | 2 | 3 };
export type Task = {
  id: string;
  name: string;
  version: number;
  status: (typeof lanes)[number];
  data: {
    assigneeId: string | null;
    caseId: string | null;
    due: string;
    priority: string;
  };
};
export type Person = {
  id: string;
  name: string;
  available: boolean;
  load: number;
};
export type Team = {
  cases: { id: string; title: string }[];
  members: Person[];
  plans: { id: string; name: string; open: number }[];
  releases: { id: string; name: string; status: string }[];
  runs: { id: string; status: string; createdAt: string }[];
  tasks: Task[];
  layout: Widget[];
  layoutVersion: number;
};
export type Card = {
  title: string;
  time: string;
  ready: boolean;
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  stale: number;
  other: number;
  requirements: number;
  gaps: number;
};
export type Reports = {
  card: Card;
  reviews: { id: string; title: string }[];
  plans: { id: string; name: string; passed: number; total: number }[];
  gaps: { id: string; key: string; title: string; status: string }[];
  destinations: { id: string; name: string; type: string }[];
  items: {
    id: string;
    name: string;
    kind: string;
    status: string;
    expiresAt: string;
    data: { last?: string; days?: number };
  }[];
};
export type AccessRule = { group: string; role: "viewer" | "editor" | "admin" };
export const blankLimits = { cases: 0, storageMiB: 0, days: 0 };
export type Administration = {
  limits: typeof blankLimits;
  version: number;
  usage: { bytes: number; cases: number; artifacts: number; expiring: number };
  projects: { id: string; name: string; people: number }[];
  members: { id: string; name: string }[];
  connections: {
    id: string;
    name: string;
    kind: string;
    rules: AccessRule[];
    version: number;
  }[];
};
export type AuditRow = {
  id: string;
  createdAt: string;
  actorEmail: string | null;
  actorId: string | null;
  action: string;
  targetId: string | null;
  targetType: string;
};
export const defaultLayout: Widget[] = widgets.map((name, i) => ({
  name,
  width: i === 3 ? 2 : 1,
}));
