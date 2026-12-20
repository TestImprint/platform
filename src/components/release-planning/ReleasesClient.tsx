import { useProjects } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { inProject } from "@/lib/projects";
import { planningQuery, type PlanSummary, type ReleaseSummary } from "@/lib/release-api";
import { compareTargets } from "./releaseUi";
import Icon from "../navbar/Icon";
import CreateDialog from "./CreateDialog";
import ReleaseOverview from "./ReleaseOverview";
import ReleaseCatalog from "./ReleaseCatalog";
import "./releases.css";

const statusRank: Record<string, number> = { active: 0, draft: 1, released: 2, archived: 3 };

function byReleaseOrder(a: ReleaseSummary, b: ReleaseSummary) {
  const rank = statusRank[a.status] - statusRank[b.status];
  if (rank) return rank;
  const date = a.status === "active" || a.status === "draft" ? compareTargets(a, b) : 0;
  return date || Date.parse(b.createdAt) - Date.parse(a.createdAt);
}

export default function ReleasesClient() {
  const { user } = useAuth();
  return (
    <ReleaseWorkspace key={user?.activeWorkspace?.id} canWrite={can(user?.activeWorkspace, "planning:write")} />
  );
}

function ReleaseWorkspace({ canWrite }: { canWrite: boolean }) {
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const { projectId } = useProjects();
  const releases = useQuery(planningQuery<ReleaseSummary[]>(inProject("/api/releases", projectId)));
  const plans = useQuery(planningQuery<PlanSummary[]>(inProject("/api/test-plans", projectId)));
  const [creating, setCreating] = useState<"release" | "plan" | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const overview = useRef<HTMLDivElement>(null);
  const ordered = [...(releases.data ?? [])].sort(byReleaseOrder);
  const selected = ordered.find((item) => item.id === selectedId) ?? ordered[0];

  async function refresh() {
    setRefreshing(true);
    try {
      await client.invalidateQueries({ queryKey: ["planning"] });
    } finally {
      setRefreshing(false);
    }
  }

  function preview(id: string) {
    setSelectedId(id);
    const panel = overview.current;
    if (panel && panel.getBoundingClientRect().top < 60) panel.scrollIntoView({ block: "start" });
  }

  return (
    <div className="release-workspace">
      <header className="rl-header">
        <h1 className="font-display">Releases</h1>
        <Link className="rl-link rl-coverage" to="/dashboard/requirements">
          <Icon name="case" />
          Requirements coverage
        </Link>
        <div className="rl-actions">
          <button
            type="button"
            className="rl-button rl-refresh"
            title="Refresh releases and plans"
            aria-label="Refresh releases and plans"
            disabled={refreshing}
            onClick={refresh}
          >
            <Icon name="refresh" />
          </button>
          {canWrite && (
            <>
              <button type="button" className="rl-button" onClick={() => setCreating("plan")}>
                <Icon name="plus" />
                New test plan
              </button>
              <button type="button" className="rl-button rl-primary" onClick={() => setCreating("release")}>
                <Icon name="plus" />
                New release
              </button>
            </>
          )}
        </div>
      </header>
      {releases.error && (
        <p role="alert" className="rl-warning">
          Couldn’t refresh releases.{" "}
          <button type="button" onClick={() => void releases.refetch()}>
            Retry
          </button>
        </p>
      )}
      {plans.error && (
        <p role="alert" className="rl-warning">
          Couldn’t refresh test plans.{" "}
          <button type="button" onClick={() => void plans.refetch()}>
            Retry
          </button>
        </p>
      )}
      {selected && (
        <div ref={overview} className="rl-preview">
          <ReleaseOverview selected={selected} select={setSelectedId} releases={ordered} />
        </div>
      )}
      <ReleaseCatalog
        canWrite={canWrite}
        releases={ordered}
        plans={plans.data ?? []}
        selected={selected?.id}
        select={preview}
        releasesLoading={releases.isLoading}
        plansLoading={plans.isLoading}
        releasesFailed={!!releases.error}
        plansFailed={!!plans.error}
      />
      {canWrite && creating && (
        <CreateDialog kind={creating} releases={ordered} onClose={() => setCreating(null)} />
      )}
    </div>
  );
}
