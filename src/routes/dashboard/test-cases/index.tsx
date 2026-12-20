import { useProjects } from "@/components/Projects";
import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { testCasesQueryOptions, testCaseCoverageQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const TestCasesListClient = lazy(() => import("@/components/TestCasesListClient"));

export const Route = createFileRoute("/dashboard/test-cases/")({
  validateSearch: (s: Record<string, unknown>): { import?: "qase"; view?: string; preview?: string } => {
    const valid = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
    if (s.import === "qase") return { import: "qase" };
    if (valid(s.preview)) return { preview: s.preview };
    return valid(s.view) ? { view: s.view } : {};
  },
  component: TestCasesPage,
});

function TestCasesPage() {
  const { projectId } = useProjects();
  const { import: importSource } = Route.useSearch();
  const { data: testCases = [] } = useQuery(testCasesQueryOptions({ projectId }));
  const { data: coverage } = useQuery(testCaseCoverageQueryOptions(projectId));

  return (
    <Suspense fallback={<RouteLoader />}>
      <TestCasesListClient key={String(projectId)} testCases={testCases as any} coverage={coverage} importSource={importSource} />
    </Suspense>
  );
}
