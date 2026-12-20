import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { fetchJson } from "@/lib/fetch-json";
import type { FlowPreview } from "@/lib/flow-preview";
import type { FlowLibraryItem } from "@/lib/types";
import Icon from "../navbar/Icon";
import {
  activeRun,
  Created,
  duration,
  Glyph,
  RunStatus,
  StatusIcon,
  titleCase,
} from "../run-history/presentation";
import { passCount, RunStrip, TestType, type Pane } from "./FlowRow";

type Props = {
  flow: FlowLibraryItem;
  initialPane: Pane;
  workspaceId?: string;
  onClose: () => void;
  onRun?: () => void;
};

function Steps({ steps }: FlowPreview) {
  if (!steps.length) return <p className="fl-hint">No steps recorded yet.</p>;
  return (
    <ol className="fl-step-list">
      {steps.map(({ action, target, status, httpStatus }, index) => (
        <li key={index}>
          <span>{index + 1}</span>
          <div>
            <strong>{titleCase(action)}</strong> {target}
          </div>
          {status && (
            <small data-status={status}>
              <StatusIcon status={status} />
              {httpStatus ? (
                <>
                  <span className="sr-only">{titleCase(status)}</span>HTTP {httpStatus}
                </>
              ) : (
                titleCase(status)
              )}
            </small>
          )}
        </li>
      ))}
    </ol>
  );
}

function History({ flow }: Pick<Props, "flow">) {
  return (
    <>
      {flow.runs.length ? (
        <div className="rh-line fl-hint">
          Newest first · UTC
          <Link className="rh-link" to="/dashboard/runs" search={{ flowId: flow.id, days: "all" }}>
            All runs <Glyph name="right" />
          </Link>
        </div>
      ) : (
        <p className="fl-hint">No runs yet.</p>
      )}
      {flow.runs.map((run) => (
        <Link className="fl-result" key={run.id} to="/dashboard/runs/$id" params={{ id: run.id }}>
          <div>
            <RunStatus status={run.status} />
            <span className="fl-hint">
              {[run.environment, flow.type === "Browser" || flow.type === "Hybrid" ? run.browser : null]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          <Created value={run.createdAt} />
          <span>{duration(run.duration)}</span>
          <Icon name="next" />
        </Link>
      ))}
    </>
  );
}

export default function FlowDrawer({ flow, workspaceId, initialPane, onClose, onRun }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pane, setPane] = useState(initialPane);
  const last = flow.runs[0];
  const external = !!flow.externalTestKey;
  const preview = useQuery({
    queryKey: ["flows", flow.id, "preview", workspaceId, last?.id, last?.status],
    queryFn: ({ signal }) =>
      fetchJson<FlowPreview>(
        "/api/flows/" +
          encodeURIComponent(flow.id) +
          "/preview" +
          (last ? "?runId=" + encodeURIComponent(last.id) : ""),
        { signal, headers: workspaceId ? { "X-Workspace": workspaceId } : undefined },
      ),
    enabled: !external && pane === "steps",
    staleTime: 4000,
    refetchInterval: last && activeRun(last.status) ? 4000 : false,
  });
  const failure = preview.data?.failure;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="rh-drawer fl-drawer"
      aria-labelledby="fl-drawer-title"
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          event.clientX < event.currentTarget.getBoundingClientRect().left
        ) {
          event.currentTarget.close();
        }
      }}
    >
      <div className="rh-line">
        <TestType flow={flow} />
        <button aria-label="Close preview" className="rh-control" onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </div>
      <h2 id="fl-drawer-title" className="font-display mt-5 text-2xl font-semibold leading-tight">
        {flow.name}
      </h2>
      <div className="fl-actions">
        <Link className="rh-link" to="/dashboard/flows/$id" params={{ id: flow.id }}>
          Open test <Glyph name="right" />
        </Link>
        {onRun && !external && (
          <button className="rh-control fl-primary" onClick={onRun}>
            <Icon name="run" /> Configure run
          </button>
        )}
      </div>
      {last && (
        <div className="fl-summary rh-line">
          <Link to="/dashboard/runs/$id" params={{ id: last.id }}>
            <RunStatus status={last.status} />
            <span className="fl-hint">Latest run{last.environment ? " · " + last.environment : ""}</span>
            <Created value={last.createdAt} />
          </Link>
          <div>
            <RunStrip runs={flow.runs} />
            <div className="fl-hint">
              {passCount(flow.runs)} of {flow.runs.length} passed
            </div>
          </div>
        </div>
      )}
      {external ? (
        <p className="fl-hint">
          This test runs in {flow.source || "an external framework"}. Its results are imported.
        </p>
      ) : (
        <div role="group" aria-label="Test preview" className="rh-tabs fl-panes">
          <button aria-pressed={pane === "steps"} onClick={() => setPane("steps")}>
            Steps ({flow.stepCount})
          </button>
          <button aria-pressed={pane === "history"} onClick={() => setPane("history")}>
            Run history
          </button>
        </div>
      )}
      {pane === "history" || external ? (
        <History flow={flow} />
      ) : (
        <>
          {preview.isPending && (
            <p role="status" className="fl-hint">
              Loading steps…
            </p>
          )}
          {preview.isError && (
            <p role="alert">
              Couldn’t load steps.{" "}
              <button className="rh-link" onClick={() => void preview.refetch()}>
                Retry
              </button>
            </p>
          )}
          {failure && last && (
            <div className="fl-failure">
              <strong>
                Step {failure.number} {failure.httpStatus ? "returned HTTP " + failure.httpStatus : "failed"} in
                the latest run
              </strong>
              <Link className="rh-link" to="/dashboard/runs/$id" params={{ id: last.id }}>
                Investigate run <Glyph name="right" />
              </Link>
            </div>
          )}
          {preview.data && <Steps steps={preview.data.steps} />}
        </>
      )}
      {flow.suites.length > 0 && (
        <section className="fl-membership">
          <h3 className="font-semibold">Suites</h3>
          {flow.suites.map((suite) => (
            <Link key={suite.id} to="/dashboard/suites/$id" params={{ id: suite.id }}>
              <Icon name="suite" /> {suite.name}
            </Link>
          ))}
        </section>
      )}
    </dialog>
  );
}
