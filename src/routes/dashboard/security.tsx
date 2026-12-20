import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";

const SecurityCenter = lazy(() => import("@/components/security/SecurityCenter"));

export const Route = createFileRoute("/dashboard/security")({
  validateSearch: (search: Record<string, unknown>): { report?: string; finding?: number } => ({
    ...(typeof search.report === "string" && /^[\w-]{1,160}$/.test(search.report) ? { report: search.report } : {}),
    ...((typeof search.finding === "number" || typeof search.finding === "string") &&
      /^(0|[1-9]\d?)$/.test(String(search.finding)) ? { finding: Number(search.finding) } : {}),
  }),
  component: SecurityPage,
});

function SecurityPage() {
  const { report, finding } = Route.useSearch();
  return <Suspense fallback={<RouteLoader />}><SecurityCenter reportId={report} linkedIndex={report ? finding : undefined} /></Suspense>;
}
