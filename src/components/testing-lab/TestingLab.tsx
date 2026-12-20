import { lazy, Suspense, useState } from "react";
import WorkspacePage from "../WorkspacePage";
import "./laboratory.css";
import { LabTabs } from "./LabUI";
const InvestigationsLab = lazy(() => import("./InvestigationsLab"));
const RunnerLab = lazy(() => import("./RunnerLab"));
const ServicesLab = lazy(() => import("./ServicesLab"));
const TeamLab = lazy(() => import("./TeamLab"));
const areas = [
  { value: "investigate", label: "Investigate" },
  { value: "runner", label: "Author & execute" },
  { value: "services", label: "Services & environments" },
  { value: "team", label: "Team & field testing" },
] as const;
type Area = (typeof areas)[number]["value"];
export default function TestingLab({ thread }: { thread?: string }) {
  const [area, setArea] = useState<Area>(() => {
    if (thread) return "team";
    const requested = new URLSearchParams(location.search).get("area");
    return areas.find((item) => item.value === requested)?.value || "investigate";
  });
  return (
    <WorkspacePage title="Testing Lab" guide="testing-lab" guideLabel="Testing Lab guide" className="lab-page">
      <LabTabs
        primary
        label="Testing Lab areas"
        value={area}
        items={areas}
        onChange={(value) => {
          setArea(value);
          const url = new URL(location.href);
          url.searchParams.set("area", value);
          url.searchParams.delete("thread");
          history.replaceState(history.state, "", url);
        }}
      />
      <div className="lab-content">
        <Suspense
          fallback={
            <p role="status" className="py-12 text-center text-sm text-slate-400">
              Opening workspace…
            </p>
          }
        >
          {area === "investigate" ? (
            <InvestigationsLab />
          ) : area === "runner" ? (
            <RunnerLab />
          ) : area === "services" ? (
            <ServicesLab />
          ) : (
            <TeamLab thread={thread} />
          )}
        </Suspense>
      </div>
    </WorkspacePage>
  );
}
