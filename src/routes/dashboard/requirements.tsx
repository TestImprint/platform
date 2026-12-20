import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
import { planningQuery, type Requirement } from "@/lib/release-api";
const RequirementsClient = lazy(() => import("@/components/release-planning/RequirementsClient"));
export const Route = createFileRoute("/dashboard/requirements")({ loader: ({ context }) => context.queryClient.ensureQueryData(planningQuery<Requirement[]>("/api/requirements")), component: () => <Suspense fallback={<RouteLoader />}><RequirementsClient /></Suspense> });
