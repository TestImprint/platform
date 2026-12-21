import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ProjectBadge, useProjects } from "@/components/Projects";
import { inProject } from "@/lib/projects";
import {
  planningQuery,
  type MemberChoice,
  type PlanSummary,
  type PlanTemplateDetail,
  type PlanTemplateRun,
  type PlanTemplateSummary,
  type ReleaseSummary,
} from "@/lib/release-api";
import Icon from "../navbar/Icon";
import { ErrorMessage } from "./PlanningUI";
import { StateLabel, SymbolIcon } from "./releaseUi";
import TemplateDialog from "./TemplateDialog";
import "./plan-templates.css";

const outcomes = ["passed", "failed", "blocked", "skipped", "retest", "untested"] as const;

function RunRow({ run }: { run: PlanTemplateRun }) {
  const { results } = run;
  const done = results.total - results.untested - results.retest;
  const counts = outcomes.filter((status) => results[status] > 0);
  return (
    <li>
      <Link to="/dashboard/test-plans/$id" params={{ id: run.id }} aria-label={run.name}>
        <div>
          <div className="pt-run-title">
            <strong>{run.name}</strong>
            <StateLabel status={run.status} />
          </div>
          <p>
            <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString(undefined, {
              dateStyle: "medium", timeStyle: "short",
            })}</time>
            {" · "}{run.release?.name ?? "Independent run"}
          </p>
          <div className="rl-segments" aria-hidden="true">
            {counts.map((status) => <i key={status} data-result={status} style={{ flex: results[status] }} />)}
          </div>
          <div className="pt-counts">
            <span>{done} of {results.total} complete</span>
            {counts.map((status) => <span key={status} data-result={status}>{results[status]} {status}</span>)}
          </div>
        </div>
        <Icon name="next" />
      </Link>
    </li>
  );
}

function TemplatePreview({ template, canWrite, releases }: {
  template: PlanTemplateDetail;
  canWrite: boolean;
  releases: ReleaseSummary[];
}) {
  const members = useQuery(planningQuery<MemberChoice[]>("/api/quality/assignees"));
  const names = new Map(members.data?.map((user) => [user.id, user.name || user.email]));
  const unavailable = template.cases.some((item) => !item.available || !item.definitionHash);
  // Keep the previewed version and case hashes fixed while the dialog is open.
  const [dialog, setDialog] = useState<{ mode: "edit" | "launch"; snapshot: PlanTemplateDetail }>();
  return (
    <>
      <div className="pt-heading">
        <div>
          <h2 className="font-display">{template.name} <ProjectBadge id={template.projectId} /></h2>
          <p>Updated <time dateTime={template.updatedAt}>{new Date(template.updatedAt).toLocaleDateString()}</time>
            {" · "}Version {template.version}</p>
        </div>
        {canWrite && (
          <div className="rl-actions">
            <button type="button" className="rl-button" onClick={() => setDialog({ mode: "edit", snapshot: template })}>
              Edit template
            </button>
            <button type="button" className="rl-button rl-primary" disabled={unavailable || !template.cases.length}
              onClick={() => setDialog({ mode: "launch", snapshot: template })}>
              <SymbolIcon name="manual" /> New run
            </button>
          </div>
        )}
      </div>
      {unavailable && <p role="alert" className="rl-warning">Edit the template to remove unavailable cases before starting a run.</p>}
      <div className="rl-detail-grid">
        <section className="rl-card">
          <div className="rl-card-head">
            <h3>Test cases ({template.cases.length})</h3>
            <span>Default assignee</span>
          </div>
          <ErrorMessage error={members.error} />
          <ol aria-label="Template cases" className="pt-scope">
            {template.cases.map(({ testCaseId, title, available, assigneeId, assigneeAvailable }) => (
              <li key={testCaseId}>
                {available ? (
                  <Link to="/dashboard/test-cases/$id" params={{ id: testCaseId }}>{title}</Link>
                ) : <span className="rl-warning">{title} · Unavailable</span>}
                <span>{!assigneeId ? "Unassigned" : !assigneeAvailable ? "Reassign before launch"
                  : names.get(assigneeId) ?? (members.isLoading ? "Loading…" : "Unavailable")}</span>
              </li>
            ))}
          </ol>
        </section>
        <section className="rl-card">
          <div className="rl-card-head">
            <h3>Run history ({template.runs.length})</h3>
            <span>Recorded results</span>
          </div>
          {template.runs.length ? (
            <ul className="rl-detail-list" aria-label="Run history">
              {template.runs.map((run) => <RunRow key={run.id} run={run} />)}
            </ul>
          ) : <p className="rl-message">No runs yet. Each run keeps its own case revisions and results.</p>}
        </section>
      </div>
      {canWrite && dialog && (
        <TemplateDialog mode={dialog.mode} template={dialog.snapshot} releases={releases} onClose={() => setDialog(undefined)} />
      )}
    </>
  );
}

export default function PlanTemplates({ canWrite, selectedId, plans, releases }: {
  canWrite: boolean;
  selectedId?: string;
  plans: PlanSummary[];
  releases: ReleaseSummary[];
}) {
  const { projectId, choose } = useProjects();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const templates = useQuery(planningQuery<PlanTemplateSummary[]>(inProject("/api/test-plan-templates", projectId)));
  const items = templates.data ?? [];
  // A run can link to an older template outside the catalog's latest 200 entries.
  const activeId = selectedId ?? items[0]?.id;
  const detail = useQuery({
    ...planningQuery<PlanTemplateDetail>(`/api/test-plan-templates/${activeId}`),
    enabled: !!activeId,
  });
  const outside = !!detail.data && projectId !== undefined && detail.data.projectId !== projectId;
  const preview = outside ? undefined : detail.data;
  const options = preview && !items.some((item) => item.id === preview.id) ? [preview, ...items] : items;
  function select(id?: string) {
    void navigate({
      to: "/dashboard/releases",
      search: (prev) => ({ ...prev, tab: "templates", template: id }),
      replace: true,
      resetScroll: false,
    });
  }
  return (
    <div className="pt-templates">
      <div className="rl-tools">
        {options.length > 0 && (
          <select className="rl-field" aria-label="Select template" value={outside ? "" : activeId}
            onChange={(event) => select(event.target.value)}>
            {!preview && <option value="" disabled>Select a template</option>}
            {options.map((item) => (
              <option key={item.id} value={item.id}>{item.name} · {item.runCount} {item.runCount === 1 ? "run" : "runs"}</option>
            ))}
          </select>
        )}
        {canWrite && (
          <button type="button" className="rl-button" aria-label="New template" title="New template" onClick={() => setCreating(true)}>
            <Icon name="plus" /> <span>New template</span>
          </button>
        )}
      </div>
      <ErrorMessage error={templates.error || detail.error} />
      {(templates.isLoading || detail.isLoading) && <p className="rl-message" role="status">Loading templates…</p>}
      {(outside || (selectedId && detail.error && !preview)) && (
        <p className="rl-message" role="status">
          {outside && <>This template is outside the current project.{" "}
            <button type="button" onClick={() => choose(undefined)}>Clear project filter</button>{" "}</>}
          <button type="button" onClick={() => select()}>Show available templates</button>
        </p>
      )}
      {templates.data && !items.length && !selectedId && (
        <div className="rl-empty" role="status">
          <SymbolIcon name="plan" size={32} />
          <h3>No templates yet</h3>
          <p>Save a set of cases and default testers for repeated manual runs.</p>
        </div>
      )}
      {preview && <TemplatePreview key={preview.id} template={preview} canWrite={canWrite} releases={releases} />}
      {creating && canWrite && <TemplateDialog mode="create" plans={plans} onClose={() => setCreating(false)} />}
    </div>
  );
}
