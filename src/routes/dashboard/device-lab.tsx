import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
const DeviceLabClient = lazy(() => import("@/components/device-lab/DeviceLabClient"));
export const Route = createFileRoute("/dashboard/device-lab")({ component: () => <Suspense fallback={<RouteLoader />}><DeviceLabClient /></Suspense> });
