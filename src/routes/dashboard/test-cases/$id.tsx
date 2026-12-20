import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { testCaseQueryOptions, flowsQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const TestCaseDetailClient = lazy(() => import("@/components/TestCaseDetailClient"));

export const Route = createFileRoute("/dashboard/test-cases/$id")({
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(testCaseQueryOptions(params.id)),
      context.queryClient.ensureQueryData(flowsQueryOptions()),
    ]);
  },
  component: TestCaseDetailPage,
});

function TestCaseDetailPage() {
  const { id } = Route.useParams();
  const { data: testCase } = useQuery(testCaseQueryOptions(id));
  const { data: flows = [] } = useQuery(flowsQueryOptions());

  if (!testCase) return null;

  return (
    <Suspense fallback={<RouteLoader />}>
      <TestCaseDetailClient testCase={testCase as any} flows={flows as any} />
    </Suspense>
  );
}
