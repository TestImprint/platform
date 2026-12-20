import { normalizeAssertion } from "@/lib/runner/assertions";
import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { flowQueryOptions, locationsQueryOptions, runsQueryOptions } from "@/lib/api";
import RouteLoader from "@/components/RouteLoader";

const FlowDetailClient = lazy(() => import("@/components/FlowDetailClient"));

export const Route = createFileRoute("/dashboard/flows/$id")({
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(flowQueryOptions(params.id)),
      context.queryClient.ensureQueryData(locationsQueryOptions()),
      context.queryClient.ensureQueryData(runsQueryOptions({ flowId: params.id, limit: 10 })),
    ]);
  },
  component: FlowDetailPage,
});

function FlowDetailPage() {
  const { id } = Route.useParams();
  const { data: flow } = useQuery(flowQueryOptions(id));
  const { data: locations = [] } = useQuery(locationsQueryOptions());
  const { data: runs = [] } = useQuery(runsQueryOptions({ flowId: id, limit: 10 }));

  if (!flow) return null;

  const parseArray = (value: unknown) => {
    try {
      const parsed = JSON.parse(typeof value === "string" ? value : "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const raw = flow as any;
  const parsedFlow = {
    ...raw,
    steps: parseArray(raw.steps).map(normalizeAssertion),
    setupSteps: parseArray(raw.setupSteps).map(normalizeAssertion),
    teardownSteps: parseArray(raw.teardownSteps).map(normalizeAssertion),
    fragmentIds: parseArray(raw.fragmentIds),
    dependencies: parseArray(raw.dependencies),
    networkMocks: parseArray(raw.networkMocks),
  };

  return (
    <Suspense fallback={<RouteLoader />}>
      <FlowDetailClient
        flow={parsedFlow}
        locations={locations}
        runs={runs as any[]}
      />
    </Suspense>
  );
}
