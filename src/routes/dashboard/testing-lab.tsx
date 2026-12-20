import { lazy, Suspense } from "react";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import RouteLoader from "@/components/RouteLoader";
const TestingLab = lazy(() => import("@/components/testing-lab/TestingLab"));
export const Route = createFileRoute("/dashboard/testing-lab")({ component: TestingLabPage });

function TestingLabPage() {
  const thread = useLocation({ select: location => {
    const params = new URLSearchParams(location.searchStr);
    const id = params.get("thread");
    return params.get("area") === "team" && id && /^[a-zA-Z0-9_-]{1,150}$/.test(id) ? id : undefined;
  } });
  return <Suspense fallback={<RouteLoader />}><TestingLab key={thread} thread={thread} /></Suspense>;
}
