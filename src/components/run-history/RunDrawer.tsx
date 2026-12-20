import { useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import type { RunHistoryRow } from "@/lib/run-history";
import Icon from "../navbar/Icon";
import {
  activeRun,
  Created,
  dayLabel,
  duration,
  flowName,
  Glyph,
  RunStatus,
  shortId,
  titleCase,
} from "./presentation";

export default function RunDrawer({
  selected,
  onSelect,
  onClose,
  workspaceId,
}: {
  selected: RunHistoryRow;
  onSelect: (row: RunHistoryRow) => void;
  onClose: () => void;
  workspaceId: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = selected.id;
  const history = useQuery({
    queryKey: ["runs", id, "context", workspaceId],
    queryFn: ({ signal }) =>
      fetchJson<RunHistoryRow[]>("/api/runs/" + encodeURIComponent(id) + "/context", {
        signal,
        headers: { "X-Workspace": workspaceId },
      }),
    staleTime: 3000,
    refetchInterval: (query) => (query.state.data?.some((r) => activeRun(r.status)) ? 4_000 : false),
  });
  const rows = history.data ?? [];
  const index = rows.findIndex((row) => row.id === id);
  const run = rows[index] ?? selected;
  const next = rows[index - 1];
  const recovered = (run.status === "failed" || run.status === "error") && next?.status === "passed";

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const el = dialog.current!;
    el.scrollTop = 0;
    el.querySelector("button")?.focus({ preventScroll: true });
  }, [id]);
  const fields = [
    ["Created", run.createdAt.slice(0, 10) + " · " + run.createdAt.slice(11, 19) + " UTC"],
    ["Duration", duration(run.duration)],
    ["Steps recorded", run._count?.stepResults ?? 0],
    ["Environment", run.environment],
    ["Browser", run.browser],
    ["Runner", titleCase(run.executionMode)],
    ["Location", run.privateLocation?.name],
    ["Trigger", titleCase(run.triggerSource)],
    ["Source", run.triggerSource === "import" ? run.flow?.source : undefined],
    ["Suite", run.suite?.name],
    ["Target", run.targetUrl],
  ] as const;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="rh-detail-title"
      className="rh-drawer"
      onClose={(event) => {
        // Let the browser return focus to the opener before unmounting the dialog.
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          event.clientX < event.currentTarget.getBoundingClientRect().left
        )
          event.currentTarget.close();
      }}
    >
      <div className="flex items-center justify-between">
        <span className="rh-mono" title={id}>
          Run {shortId(id)}
        </span>
        <button
          type="button"
          className="rh-control"
          aria-label="Close details"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
      </div>
      <h2 id="rh-detail-title" className="font-display text-2xl font-semibold mt-5 mb-3">
        {flowName(run)}
      </h2>
      <div className="flex items-center justify-between gap-3">
        <RunStatus status={run.status} />
        <Link className="rh-link" to="/dashboard/runs/$id" params={{ id }}>
          Open full run <Glyph name="right" />
        </Link>
      </div>
      {recovered && (
        <div className="rh-recovery">
          The next run of this flow passed on {dayLabel(next.createdAt)}.
          <button type="button" className="rh-link" onClick={() => onSelect(next)}>
            View run {shortId(next.id)} <Glyph name="right" />
          </button>
        </div>
      )}
      <dl>
        {fields.map(([name, value]) =>
          value != null && value !== "" ? (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <h3 className="font-semibold mb-2">Runs of this flow</h3>
      {history.isPending && <p role="status">Loading nearby runs…</p>}
      {history.isError && (
        <p role="alert">
          Couldn’t load nearby runs.{" "}
          <button className="rh-link" onClick={() => void history.refetch()}>
            Retry
          </button>
        </p>
      )}
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          className="rh-neighbor"
          aria-current={row.id === id}
          onClick={() => onSelect(row)}
        >
          <span className="rh-mono">{shortId(row.id)}</span>
          <RunStatus status={row.status} />
          <Created value={row.createdAt} />
        </button>
      ))}
    </dialog>
  );
}
