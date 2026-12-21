import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const SecurityCenter = lazy(() => import("@/components/security/SecurityCenter"));

const isReportId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,160}$/.test(id);

export const Route = createFileRoute("/dashboard/security")({
  validateSearch: (search: Record<string, unknown>): { report?: string; baseline?: string; finding?: number } => ({
    ...(isReportId(search.report) ? { report: search.report } : {}),
    ...(isReportId(search.report) && isReportId(search.baseline) ? { baseline: search.baseline } : {}),
    ...((typeof search.finding === "number" || typeof search.finding === "string") &&
      /^(0|[1-9]\d?)$/.test(String(search.finding)) ? { finding: Number(search.finding) } : {}),
  }),
  component: SecurityPage,
});

function SecurityPage() {
  const { report, baseline, finding } = Route.useSearch();
  return <Suspense fallback={<RouteLoader />}>
    <SecurityCenter reportId={report} baselineId={baseline} linkedIndex={report ? finding : undefined} />
  </Suspense>;
}
