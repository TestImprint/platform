import { useProjects } from "@/components/Projects";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { schedulesQueryOptions, type ScheduleSummary } from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import Icon from "./navbar/Icon";
import { Glyph } from "./run-history/presentation";
import ScheduleEditor from "./schedules/ScheduleEditor";
import { ScheduleList, ScheduleOverview, type StatusFilter } from "./schedules/ScheduleList";
import ScheduleConfirmation from "./schedules/ScheduleConfirmation";
import "./schedules/schedules.css";

type Change = { kind: "delete" | "pause" | "resume"; schedule: ScheduleSummary };
type Editor = { kind: "edit"; schedule: ScheduleSummary } | { kind: "create" };

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

async function changeSchedule(workspaceId: string, { kind, schedule }: Change) {
  const suite = encodeURIComponent(schedule.suiteId);
  const path = `/api/suites/${suite}/schedules/${encodeURIComponent(schedule.id)}`;
  const headers = { "X-Workspace": workspaceId };
  return fetchJson(
    path,
    kind === "delete"
      ? { method: "DELETE", headers }
      : {
          method: "PATCH",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ active: kind === "resume" }),
        },
  );
}

export default function SchedulesClient() {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const canManage = can(workspace, "schedules:manage");
  return (
    <ScheduleWorkspace
      key={workspace?.id}
      workspaceId={workspace?.id ?? ""}
      canManage={canManage}
      canSchedule={canManage && can(workspace, "runs:execute")}
    />
  );
}

function ScheduleWorkspace({
  workspaceId,
  canManage,
  canSchedule,
}: {
  workspaceId: string;
  canManage: boolean;
  canSchedule: boolean;
}) {
  const client = useQueryClient();
  const query = useQuery({ ...schedulesQueryOptions(workspaceId, useProjects().projectId), refetchInterval: 30_000, retry: 1 });
  const [filter, setFilter] = useState<StatusFilter>("All");
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<Editor | Change | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function clearFilters() {
    setFilter("All");
    setSearch("");
  }
  async function refreshData() {
    await Promise.all(["schedules", "suites"].map((key) => client.invalidateQueries({ queryKey: [key] })));
  }
  const change = useMutation({
    mutationFn: (action: Change) => changeSchedule(workspaceId, action),
    onSuccess: async (_, { kind }) => {
      await refreshData();
      setDialog(null);
      setNotice(
        kind === "delete" ? "Schedule deleted." : kind === "pause" ? "Schedule paused." : "Schedule resumed.",
      );
    },
  });

  function act(action: Change | Editor) {
    change.reset();
    setNotice("");
    if (
      action.kind === "pause" ||
      (action.kind === "resume" && Date.parse(action.schedule.nextRunAt) > Date.now())
    ) {
      change.mutate(action);
    } else {
      setDialog(action);
    }
  }

  function closeDialog() {
    if (!change.isPending) {
      change.reset();
      setDialog(null);
    }
  }

  return (
    <div className="schedule-workspace">
      <header className="sc-header">
        <h1 className="font-display">Schedules</h1>
        <span className="sc-zone" title={zone}>
          <Glyph name="pending" circle />
          {zone.replaceAll("_", " ")}
        </span>
        <Link className="sc-history" to="/dashboard/runs" search={{ triggerSource: "schedule", days: "all" }}>
          <Icon name="run" /> Scheduled runs
        </Link>
        <button
          className="sc-button sc-refresh"
          type="button"
          aria-label="Refresh schedules"
          title="Refresh schedules"
          disabled={query.isFetching}
          onClick={() => {
            void query.refetch();
            for (const key of ["suites", "environments"]) {
              void client.invalidateQueries({ queryKey: [key, "scheduler", workspaceId] });
            }
          }}
        >
          <Icon name="refresh" />
        </button>
        {canSchedule && (
          <button
            className="sc-button sc-primary"
            type="button"
            disabled={change.isPending}
            onClick={() => act({ kind: "create" })}
          >
            <Icon name="plus" /> New schedule
          </button>
        )}
      </header>
      {query.isError && (
        <div className="sc-alert" role="alert">
          {query.data
            ? "Couldn’t refresh schedules. Showing the last available data."
            : "Couldn’t load schedules."}
          <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Try again
          </button>
        </div>
      )}
      {change.error && !dialog && (
        <div className="sc-alert" role="alert">
          {change.error.message}
          <button type="button" onClick={() => change.reset()}>
            Dismiss
          </button>
        </div>
      )}
      {query.isPending && (
        <p role="status" className="sc-empty">
          Loading schedules…
        </p>
      )}
      {query.data &&
        (query.data.length ? (
          <>
            <ScheduleOverview schedules={query.data} filter={filter} onFilter={setFilter} />
            <ScheduleList
              schedules={query.data}
              filter={filter}
              search={search}
              onSearch={setSearch}
              onClear={clearFilters}
              canManage={canManage}
              canSchedule={canSchedule}
              busy={change.isPending}
              onAction={(kind, schedule) => act({ kind, schedule })}
            />
          </>
        ) : (
          <section className="sc-empty">
            <Glyph name="calendar" />
            <h2 className="font-display">No schedules yet</h2>
            <p>
              {canSchedule
                ? "Choose a suite and how often it should run."
                : "Recurring suite runs will appear here."}
            </p>
            <Link to="/dashboard/suites">
              Browse suites <Glyph name="right" />
            </Link>
          </section>
        ))}
      {dialog &&
        (dialog.kind === "create" || dialog.kind === "edit" ? (
          <ScheduleEditor
            schedule={dialog.kind === "edit" ? dialog.schedule : undefined}
            onClose={closeDialog}
            onSaved={(message) => {
              if (dialog.kind === "create") clearFilters();
              setDialog(null);
              setNotice(message);
              void refreshData();
            }}
          />
        ) : (
          <ScheduleConfirmation
            schedule={dialog.schedule}
            deleting={dialog.kind === "delete"}
            onClose={closeDialog}
            onConfirm={() => change.mutate(dialog)}
            busy={change.isPending}
            error={change.error?.message}
          />
        ))}
      {notice && (
        <div className="sc-notice" role="status">
          <Glyph name="check" circle />
          {notice}
        </div>
      )}
    </div>
  );
}
