import { Glyph } from "../run-history/presentation";
import { can } from "@/lib/permissions";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import {
  planningQuery,
  type CaseChoice,
  type MemberChoice,
  type PlanCase,
  type PlanDetail,
  type PlanningHistory,
  type StepEvidence,
} from "@/lib/release-api";
import {
  Badge,
  CasePicker,
  ErrorMessage,
  inputStyle,
  Panel,
  primaryStyle,
  ReadinessStrip,
  secondaryStyle,
  usePlanningAction,
} from "./PlanningUI";

import TemplateDialog from "./TemplateDialog";

const resultStatuses = ["untested", "passed", "failed", "blocked", "skipped", "retest"];

export default function TestPlanClient({ id }: { id: string }) {
  const query = useQuery({ ...planningQuery<PlanDetail>(`/api/test-plans/${id}`), refetchInterval: 5000 });
  const cases = useQuery(planningQuery<CaseChoice[]>("/api/test-cases"));
  const members = useQuery(planningQuery<MemberChoice[]>("/api/quality/assignees"));
  const suites = useQuery(planningQuery<Array<{ id: string; name: string }>>("/api/suites"));
  const { user } = useAuth();
  const canWrite = can(user?.activeWorkspace, "planning:write");
  const canApprove = canWrite && can(user?.activeWorkspace, "quality:manage");
  const [selected, setSelected] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const action = usePlanningAction();
  const plan = query.data;
  if (!plan)
    return (
      <div className="py-10">
        <ErrorMessage error={query.error} />
        <p className="text-sm text-slate-400">Loading test plan…</p>
      </div>
    );
  const open =
    !["completed", "archived"].includes(plan.status) &&
    !["released", "archived"].includes(plan.release?.status || "");
  const editable = canWrite && open;
  const canReview = open && can(user?.activeWorkspace, "runs:review");
  const canRun = open && can(user?.activeWorkspace, "runs:execute");
  const active = plan.cases.find((item) => item.id === activeId) || plan.cases[0];
  const visibleCases = plan.cases.filter((item) =>
    [item.definition.title, item.assignee?.name, item.assignee?.email].some((text) =>
      text?.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  return (
    <div className="release-workspace pd-workspace">
      <div className="rl-detail-meta">
        <Link to="/dashboard/releases" className="rl-link">
          ← Releases &amp; test plans
        </Link>
        {plan.templateId && (
          <Link className="rl-link" to="/dashboard/releases" search={{ tab: "templates", template: plan.templateId }}>
            Template history
          </Link>
        )}
        <Badge status={plan.status} />
        {plan.release ? (
          <Link to="/dashboard/releases/$id" params={{ id: plan.release.id }} className="rl-link">
            {plan.release.name} <Glyph name="right" />
          </Link>
        ) : (
          <span>Independent cycle</span>
        )}
      </div>
      <header className="rl-header">
        <h1 className="font-display">{plan.name}</h1>
        <div className="rl-actions">
          {canWrite && plan.cases.length > 0 && (
            <button type="button" className={secondaryStyle} onClick={() => setSavingTemplate(true)}>
              Save as template
            </button>
          )}
          {editable && (
            <button type="button" onClick={() => setAdding((value) => !value)} className={secondaryStyle}>
              {adding ? "Close selection" : "Select test cases"}
            </button>
          )}
          {canApprove && editable && (
            <button
              type="button"
              disabled={!plan.readiness.ready || action.isPending}
              onClick={() =>
                action.mutate({ path: `/api/test-plans/${id}`, method: "PATCH", body: { status: "completed" } })
              }
              className={primaryStyle}
            >
              Complete test plan
            </button>
          )}
          {canApprove &&
            ["completed", "archived"].includes(plan.status) &&
            !["released", "archived"].includes(plan.release?.status || "") && (
              <button
                type="button"
                onClick={() =>
                  action.mutate({ path: `/api/test-plans/${id}`, method: "PATCH", body: { status: "active" } })
                }
                className={secondaryStyle}
              >
                Reopen test plan
              </button>
            )}
          {editable && (
            <button
              type="button"
              onClick={() =>
                action.mutate({ path: `/api/test-plans/${id}`, method: "PATCH", body: { status: "archived" } })
              }
              className={secondaryStyle}
            >
              Archive plan
            </button>
          )}
        </div>
      </header>
      {savingTemplate && canWrite && (
        <TemplateDialog mode="create" source={plan} onClose={() => setSavingTemplate(false)} />
      )}
      {plan.description && <p className="pd-description">{plan.description}</p>}
      <ErrorMessage error={query.error || cases.error || members.error || suites.error || action.error} />
      <ReadinessStrip readiness={plan.readiness} />
      {adding && editable && (
        <Panel className="p-6">
          <CasePicker
            cases={cases.data || []}
            selected={selected}
            onChange={setSelected}
            excluded={plan.cases.flatMap((item) => (item.testCaseId ? [item.testCaseId] : []))}
          />
          <button
            type="button"
            disabled={!selected.length || action.isPending}
            onClick={() =>
              action.mutate(
                { path: `/api/test-plans/${id}/cases`, body: { testCaseIds: selected } },
                {
                  onSuccess: () => {
                    setSelected([]);
                    setAdding(false);
                  },
                },
              )
            }
            className={`${primaryStyle} mt-4`}
          >
            Freeze selected cases
          </button>
        </Panel>
      )}
      {(editable || (canRun && plan.suiteId)) && (
        <div className="pd-options">
          {editable && <PlanSettings key={`${plan.id}:${plan.suiteId}`} plan={plan} suites={suites.data || []} />}
          {canRun && plan.suiteId && <RunPlan id={id} />}
        </div>
      )}
      <div className="pd-execution">
        <Panel className="pd-queue">
          <div className="border-b border-white/5 px-5 py-4">
            <h2 className="font-display text-lg font-semibold text-white">Execution queue</h2>
            {!!plan.cases.length && (
              <label className="rl-search">
                <Glyph name="search" />
                <input
                  type="search"
                  aria-label="Search execution queue"
                  placeholder="Find case or tester"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
            )}
          </div>
          <div className="pd-queue-items">
            {!visibleCases.length && !!plan.cases.length && (
              <p className="p-4 text-sm text-slate-400">No matching cases.</p>
            )}
            {visibleCases.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={active?.id === entry.id}
                onClick={() => setActiveId(entry.id)}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-xs text-slate-400">
                    {entry.assignee?.name || entry.assignee?.email || "Unassigned"}
                  </span>
                  <Badge status={entry.effectiveStatus} />
                </div>
                <p className="mt-2 break-words text-sm font-medium text-slate-200">{entry.definition.title}</p>
              </button>
            ))}
            {!plan.cases.length && (
              <p className="p-8 text-sm leading-6 text-slate-500">
                Select test cases to begin this cycle. Existing case results do not count until evidence belongs to
                this scope.
              </p>
            )}
          </div>
        </Panel>
        {active ? (
          <CaseExecution
            key={`${active.id}:${active.updatedAt}`}
            planId={id}
            entry={active}
            members={members.data || []}
            editable={editable}
            canReview={canReview}
          />
        ) : (
          <Panel className="p-12 text-center text-sm text-slate-500">
            Your guided execution workspace will appear here.
          </Panel>
        )}
      </div>
    </div>
  );
}

function PlanSettings({ plan, suites }: { plan: PlanDetail; suites: Array<{ id: string; name: string }> }) {
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState(plan.name);
  const [description, setDescription] = useState(plan.description || "");
  const [suiteId, setSuiteId] = useState(plan.suiteId || "");
  const action = usePlanningAction();
  return (
    <div className="pd-settings">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="text-xs font-semibold text-cyan-300"
      >
        {expanded ? "Hide plan settings" : "Edit plan settings and automation suite"}
      </button>
      {expanded && (
        <form
          className="mt-5 grid gap-4 md:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            action.mutate(
              {
                path: `/api/test-plans/${plan.id}`,
                method: "PATCH",
                body: { name, description: description || null, suiteId: suiteId || null },
              },
              { onSuccess: () => setExpanded(false) },
            );
          }}
        >
          <label className="grid gap-2 text-xs text-slate-400">
            Plan name
            <input
              className={inputStyle}
              required
              maxLength={180}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="grid gap-2 text-xs text-slate-400">
            Automation suite
            <select
              aria-label="Automation suite"
              className={inputStyle}
              value={suiteId}
              onChange={(event) => setSuiteId(event.target.value)}
            >
              <option value="">Manual only</option>
              {suites.map((suite) => (
                <option key={suite.id} value={suite.id}>
                  {suite.name}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-2 text-xs text-slate-400 md:col-span-2">
            Description
            <textarea
              rows={2}
              className={inputStyle}
              maxLength={8000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <button className={`${primaryStyle} justify-self-start`} disabled={action.isPending}>
            Save plan settings
          </button>
          <ErrorMessage error={action.error} />
        </form>
      )}
    </div>
  );
}

function RunPlan({ id }: { id: string }) {
  const environments = useQuery(planningQuery<Array<{ id: string; name: string }>>("/api/environments"));
  const [environmentId, setEnvironmentId] = useState("");
  const [url, setUrl] = useState("");
  const [browser, setBrowser] = useState("chromium");
  const action = usePlanningAction();
  return (
    <details className="pd-run-plan">
      <summary>Run the automation suite</summary>
      <p className="mt-2 text-xs leading-5 text-slate-400">
        The latest launch supplies automated evidence for this plan. Each browser and data row must pass.
      </p>
      <form
        className="mt-5 grid items-end gap-3 md:grid-cols-[1fr_1.2fr_.7fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          action.mutate({
            path: `/api/test-plans/${id}/run`,
            body: { ...(environmentId ? { environmentId } : { targetUrl: url }), browser },
          });
        }}
      >
        <label className="grid gap-2 text-xs text-slate-400">
          Environment
          <select
            aria-label="Environment"
            className={inputStyle}
            value={environmentId}
            onChange={(event) => setEnvironmentId(event.target.value)}
          >
            <option value="">Ad-hoc target</option>
            {environments.data?.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-2 text-xs text-slate-400">
          Target URL
          <input
            type="url"
            required={!environmentId}
            disabled={Boolean(environmentId)}
            className={inputStyle}
            placeholder="https://staging.example.com"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <label className="grid gap-2 text-xs text-slate-400">
          Browser
          <select
            aria-label="Browser"
            className={inputStyle}
            value={browser}
            onChange={(event) => setBrowser(event.target.value)}
          >
            <option value="chromium">Chromium</option>
            <option value="firefox">Firefox</option>
            <option value="webkit">WebKit</option>
          </select>
        </label>
        <button className={primaryStyle} disabled={action.isPending || (!environmentId && !url)}>
          {action.isPending ? "Queuing…" : "Run suite"}
        </button>
      </form>
      <div className="mt-3">
        <ErrorMessage error={action.error || environments.error} />
        {action.isSuccess && (
          <p role="status" className="text-xs text-emerald-300">
            Suite queued. Evidence will update as runs and reviews finish.
          </p>
        )}
      </div>
    </details>
  );
}

function CaseExecution({
  planId,
  entry,
  members,
  editable,
  canReview,
}: {
  planId: string;
  entry: PlanCase;
  members: MemberChoice[];
  editable: boolean;
  canReview: boolean;
}) {
  const [assigneeId, setAssigneeId] = useState(entry.assigneeId || "");
  const [status, setStatus] = useState(entry.status);
  const [notes, setNotes] = useState(entry.notes);
  const [evidence, setEvidence] = useState(entry.evidence.join("\n"));
  const [steps, setSteps] = useState<StepEvidence[]>(entry.stepResults);
  const [runId, setRunId] = useState(entry.runId || "");
  const [showHistory, setShowHistory] = useState(false);
  const history = useQuery({
    ...planningQuery<PlanningHistory[]>(`/api/test-plans/${planId}/cases/${entry.id}/history`),
    enabled: showHistory,
  });
  const action = usePlanningAction();
  const updateStep = (index: number, change: Partial<StepEvidence>) =>
    setSteps((current) => {
      const old = current.find((step) => step.index === index) || { index, status: "untested", notes: "" };
      return [...current.filter((step) => step.index !== index), { ...old, ...change }].sort(
        (a, b) => a.index - b.index,
      );
    });
  const save = () =>
    action.mutate({
      path: `/api/test-plans/${planId}/cases/${entry.id}`,
      method: "PATCH",
      body: {
        status,
        assigneeId: assigneeId || null,
        notes,
        evidence: evidence
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean),
        stepResults: steps,
        expectedUpdatedAt: entry.updatedAt,
      },
    });
  return (
    <Panel className="min-w-0 overflow-hidden">
      <div className="border-b border-white/5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-slate-500">Frozen case · {entry.definitionHash.slice(0, 10)}</p>
            <h2 className="mt-2 break-words font-display text-2xl font-bold text-white">
              {entry.definition.title}
            </h2>
          </div>
          <Badge status={entry.effectiveStatus} />
        </div>
        {entry.definition.description && (
          <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-400">
            {entry.definition.description}
          </p>
        )}
        {entry.testCaseId && (
          <Link
            to="/dashboard/test-cases/$id"
            params={{ id: entry.testCaseId }}
            className="mt-3 inline-block text-xs text-cyan-300"
          >
            Open source test case →
          </Link>
        )}
        {entry.stale && (
          <div role="status" className="mt-5 rounded-xl border border-amber-400/20 bg-amber-400/5 p-4">
            <p className="text-sm text-amber-200">The source definition changed or was removed.</p>
            <p className="mt-2 text-xs leading-5 text-slate-400">
              Existing evidence is preserved. Accept the current definition to start a retest; earlier results stay
              in history.
            </p>
            {editable && entry.testCaseId && (
              <button
                type="button"
                onClick={() => action.mutate({ path: `/api/test-plans/${planId}/cases/${entry.id}/refresh` })}
                disabled={action.isPending}
                className={`${secondaryStyle} mt-3`}
              >
                Accept latest definition & retest
              </button>
            )}
          </div>
        )}
      </div>
      <div className="space-y-6 p-6">
        {entry.runEvidence.length > 0 && (
          <section>
            <h3 className="text-sm font-semibold text-white">Automated evidence</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Quality verdicts for this plan’s latest launch take precedence over manual status.
            </p>
            <div className="mt-3 grid gap-2">
              {entry.runEvidence.map((run) => (
                <Link
                  key={run.id}
                  to="/dashboard/runs/$id"
                  params={{ id: run.id }}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-white/10 px-3 py-3 text-xs"
                >
                  <span className="min-w-0 flex-1 text-slate-300">
                    {run.environment} / {run.browser}
                  </span>
                  <Badge status={run.status} />
                  <span className="text-cyan-300">Inspect →</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        <fieldset disabled={!canReview} className="min-w-0 space-y-6">
          <label className="grid gap-2 text-xs text-slate-400">
            Assigned tester
            <select
              aria-label="Assigned tester"
              className={inputStyle}
              value={assigneeId}
              onChange={(event) => setAssigneeId(event.target.value)}
            >
              <option value="">Unassigned</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name || member.email}
                </option>
              ))}
            </select>
          </label>
          {entry.definition.preConditions && (
            <section className="rounded-lg bg-white/[.025] p-4">
              <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Before you start</h3>
              <p className="mt-2 whitespace-pre-wrap text-sm text-slate-300">{entry.definition.preConditions}</p>
            </section>
          )}
          <section>
            <h3 className="text-sm font-semibold text-white">Guided manual execution</h3>
            <p className="mt-1 text-xs text-slate-500">Record an outcome and observation for each frozen step.</p>
            <ol className="mt-4 space-y-3">
              {entry.definition.steps.map((step, index) => {
                const result = steps.find((item) => item.index === index);
                return (
                  <li key={step.id || index} className="rounded-xl border border-white/[.08] p-4">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 font-mono text-[10px] text-cyan-300">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-6 text-slate-200">
                        {step.instruction}
                      </p>
                    </div>
                    {step.expectedResult && (
                      <p className="mt-3 whitespace-pre-wrap border-l border-emerald-400/30 pl-3 text-xs leading-5 text-slate-400">
                        <span className="font-semibold text-emerald-300">Expected: </span>
                        {step.expectedResult}
                      </p>
                    )}
                    <div className="mt-4 grid gap-3 sm:grid-cols-[150px_1fr]">
                      <label className="grid gap-2 text-xs text-slate-500">
                        Step {index + 1} outcome
                        <select
                          aria-label={`Step ${index + 1} outcome`}
                          className={inputStyle}
                          value={result?.status || "untested"}
                          onChange={(event) => updateStep(index, { status: event.target.value })}
                        >
                          {resultStatuses.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="grid gap-2 text-xs text-slate-500">
                        Step {index + 1} observation
                        <input
                          className={inputStyle}
                          maxLength={2000}
                          value={result?.notes || ""}
                          onChange={(event) => updateStep(index, { notes: event.target.value })}
                          placeholder="What did you observe?"
                        />
                      </label>
                    </div>
                  </li>
                );
              })}
            </ol>
            {!entry.definition.steps.length && (
              <p className="mt-4 rounded-lg border border-dashed border-white/10 p-5 text-xs text-slate-500">
                This case has no manual steps. Use the case description and record your execution notes.
              </p>
            )}
          </section>
          {entry.definition.postConditions && (
            <section className="rounded-lg bg-white/[.025] p-4">
              <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-500">After execution</h3>
              <p className="mt-2 whitespace-pre-wrap text-sm text-slate-300">{entry.definition.postConditions}</p>
            </section>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-2 text-xs text-slate-400">
              Case outcome
              <select
                aria-label="Case outcome"
                className={inputStyle}
                value={status}
                onChange={(event) => setStatus(event.target.value)}
              >
                {resultStatuses.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-2 text-xs text-slate-400">
              Execution notes
              <textarea
                className={inputStyle}
                rows={3}
                maxLength={8000}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Include a reason for blocked or skipped cases."
              />
            </label>
          </div>
          <label className="grid gap-2 text-xs text-slate-400">
            Evidence links, one per line
            <textarea
              className={inputStyle}
              rows={2}
              value={evidence}
              onChange={(event) => setEvidence(event.target.value)}
              placeholder="https://your-evidence.example/screenshot.png"
            />
          </label>
          <button type="button" disabled={action.isPending || entry.stale} onClick={save} className={primaryStyle}>
            {action.isPending ? "Saving…" : "Save execution evidence"}
          </button>
          {entry.definition.linkedFlow && (
            <div className="border-t border-white/10 pt-5">
              <label className="grid gap-2 text-xs text-slate-400">
                Attach a new automated run
                <input
                  className={inputStyle}
                  value={runId}
                  onChange={(event) => setRunId(event.target.value)}
                  placeholder="Run ID from the matching frozen flow"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={!runId.trim() || action.isPending || entry.stale}
                  onClick={() =>
                    action.mutate({
                      path: `/api/test-plans/${planId}/cases/${entry.id}`,
                      method: "PATCH",
                      body: { runId: runId.trim(), expectedUpdatedAt: entry.updatedAt },
                    })
                  }
                  className={secondaryStyle}
                >
                  Attach canonical run evidence
                </button>
                {entry.runId && (
                  <button
                    type="button"
                    disabled={action.isPending}
                    onClick={() =>
                      action.mutate({
                        path: `/api/test-plans/${planId}/cases/${entry.id}`,
                        method: "PATCH",
                        body: { runId: null, status: "retest", expectedUpdatedAt: entry.updatedAt },
                      })
                    }
                    className={secondaryStyle}
                  >
                    Remove attached run
                  </button>
                )}
              </div>
            </div>
          )}
        </fieldset>
        <ErrorMessage error={action.error} />
        {action.isSuccess && (
          <p role="status" className="text-xs text-emerald-300">
            Execution evidence saved.
          </p>
        )}
        <div className="border-t border-white/10 pt-5">
          <button
            type="button"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((value) => !value)}
            className="text-xs font-semibold text-cyan-300"
          >
            {showHistory ? "Hide execution history" : "View execution history"}
          </button>
          {showHistory && (
            <div className="mt-4 space-y-3">
              <ErrorMessage error={history.error} />
              {history.isLoading && <p className="text-xs text-slate-500">Loading history…</p>}
              {history.data?.length === 0 && (
                <p className="text-xs text-slate-500">No saved executions in this cycle yet.</p>
              )}
              {history.data?.map((result) => (
                <div key={result.id} className="rounded-lg border border-white/10 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <Badge status={result.status} />
                    <time className="text-[10px] text-slate-500">
                      {new Date(result.createdAt).toLocaleString()}
                    </time>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-500">
                    {result.user?.name || result.user?.email || "Former workspace member"} · Definition{" "}
                    {result.definitionHash.slice(0, 10)}
                  </p>
                  {result.notes && (
                    <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-slate-300">{result.notes}</p>
                  )}
                  {result.evidence.map((url, index) => (
                    <a
                      key={`${url}:${index}`}
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 block break-all text-xs text-cyan-300"
                    >
                      Evidence {index + 1} ↗
                    </a>
                  ))}
                  {result.runId && (
                    <Link
                      to="/dashboard/runs/$id"
                      params={{ id: result.runId }}
                      className="mt-2 inline-block text-xs text-cyan-300"
                    >
                      Attached run →
                    </Link>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}
