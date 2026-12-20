import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
import { planningQuery, type PlanDetail } from "@/lib/release-api";
const TestPlanClient = lazy(() => import("@/components/release-planning/TestPlanClient"));
export const Route = createFileRoute("/dashboard/test-plans/$id")({ loader: ({ context, params }) => context.queryClient.ensureQueryData(planningQuery<PlanDetail>(`/api/test-plans/${params.id}`)), component: Page });
function Page() { const { id } = Route.useParams(); return <Suspense fallback={<RouteLoader />}><TestPlanClient id={id} /></Suspense>; }
