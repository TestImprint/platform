import { lazy, Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
const DeviceProfilesClient = lazy(() => import("@/components/DeviceProfilesClient"));
export const Route = createFileRoute("/dashboard/devices")({ component: () => <Suspense fallback={<RouteLoader />}><DeviceProfilesClient /></Suspense> });
