import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
const TestDataClient = lazy(() => import("@/components/test-data/TestDataClient"));
export const Route = createFileRoute("/dashboard/test-data")({ component: () => <Suspense fallback={<RouteLoader />}><TestDataClient /></Suspense> });
