import type { RunSummary } from "./types";

export type RunHistoryFilters = {
  flowId?: string;
  suiteId?: string;
  triggerSource?: string;
  executionMode?: string;
  search?: string;
  status?: string;
  days?: 7 | 30 | 90 | "all";
  sort?: "createdAt" | "duration";
  direction?: "asc" | "desc";
  page?: number;
};

export type RunHistoryRow = Pick<RunSummary,
  | "id" | "flowId" | "status" | "environment" | "browser" | "targetUrl"
  | "triggerSource" | "executionMode" | "createdAt" | "duration"
  | "flow" | "suite" | "privateLocation" | "_count"
>;

export type RunHistoryData = {
  rows: RunHistoryRow[];
  total: number;
  page: number;
  pageSize: number;
  // The selected status only filters the page. The overview covers all status tabs.
  counts: Record<string, number>;
  recent: RunHistoryRow[];
  avgDuration: number | null;
  today: string;
  buckets: { date: string; passed: number; failed: number; error: number; avgDuration: number | null }[];
};

export function completedOutcomes({ passed = 0, failed = 0, error = 0 }: RunHistoryData["counts"]) {
  const finished = passed + failed + error;
  const passRate = finished ? Math.round((passed * 1000) / finished) / 10 + "%" : "—";
  return { passed, failed, error, finished, passRate };
}

// The server returns only UTC dates with completed results. Keep gaps on the axis.
export function dailyOutcomes(today: string, days: number, buckets: RunHistoryData["buckets"]) {
  const map = new Map(buckets.map((bucket) => [bucket.date, bucket]));
  const midnight = Date.parse(today);
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(midnight - (days - 1 - i) * 86400000).toISOString().slice(0, 10);
    return map.get(date) ?? { date, passed: 0, failed: 0, error: 0, avgDuration: null };
  });
}

/** The router can decode numeric query parameters before the API receives them. */
export function parseRunHistoryFilters(raw: Record<string, unknown>): RunHistoryFilters {
  const filters: RunHistoryFilters = {};
  for (const key of ["flowId", "suiteId", "triggerSource", "executionMode", "status", "search"] as const) {
    const value = raw[key];
    if (typeof value === "string" && value) filters[key] = value;
  }
  if (typeof raw.search === "number") filters.search = String(raw.search);
  const days = typeof raw.days === "string" ? Number(raw.days) : raw.days;
  if (raw.days === "all") filters.days = "all";
  else if (days === 7 || days === 30 || days === 90) filters.days = days;
  if (raw.sort === "duration" || raw.sort === "createdAt") filters.sort = raw.sort;
  if (raw.direction === "asc" || raw.direction === "desc") filters.direction = raw.direction;
  const page = typeof raw.page === "string" ? Number(raw.page) : raw.page;
  if (typeof page === "number" && Number.isSafeInteger(page) && page > 0) filters.page = page;
  return filters;
}
