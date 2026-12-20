import { ItemProject } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { lazy, Suspense, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import Icon from "./navbar/Icon";
import "./case-library/workspace.css";
import type { TestCaseDetail, TestCaseResultDetail } from "@/lib/types";
import { QaseResults } from "./qase/QaseResults";
import { CaseSteps } from "./qase/QaseSteps";
import { withoutStep } from "./qase/outline";

const DefinitionHistory = lazy(() => import("./DefinitionHistory"));

type FlowOption = { id: string; name: string; source: string; stepCount: number };

type Props = {
  testCase: TestCaseDetail;
  flows: FlowOption[];
};

const VALID_STATUSES = ["draft", "active", "archived"];
const VALID_PRIORITIES = ["critical", "high", "medium", "low"];

const VALID_SEVERITIES = ["Normal", "Minor", "Major", "Critical", "Blocker"];
const VALID_TYPES = ["Other", "Functional", "Smoke", "Regression", "Security", "Usability", "Performance", "Acceptance"];
const VALID_LAYERS = ["Not set", "E2E", "API", "Unit"];
const VALID_BEHAVIORS = ["Not set", "Positive", "Negative", "Destructive"];
const VALID_AUTOMATION_STATUSES = ["Not automated", "To be automated", "Automated"];

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-slate-500/10 text-slate-400 border-slate-500/20",
  active: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  archived: "bg-amber-500/10 text-amber-400 border-amber-500/20",
};

function parseTags(tags: string): string[] {
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function TestCaseDetailClient(props: Props) {
  return <CaseDetails key={props.testCase.id} {...props} />;
}

function CaseDetails({ testCase: initial, flows }: Props) {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "cases:write");
  const canReview = can(user?.activeWorkspace, "runs:review");
  const navigate = useNavigate();
  const [tc, setTc] = useState(initial);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(tc.title);
  const [description, setDescription] = useState(tc.description || "");
  const [tagsInput, setTagsInput] = useState(parseTags(tc.tags).join(", "));
  const [severity, setSeverity] = useState(tc.severity || "Normal");
  const [type, setType] = useState(tc.type || "Other");
  const [layer, setLayer] = useState(tc.layer || "Not set");
  const [isFlaky, setIsFlaky] = useState(tc.isFlaky || false);
  const [behavior, setBehavior] = useState(tc.behavior || "Not set");
  const [automationStatus, setAutomationStatus] = useState(tc.automationStatus || "Not automated");
  const [muted, setMuted] = useState(tc.muted || false);
  const [preConditions, setPreConditions] = useState(tc.preConditions || "");
  const [postConditions, setPostConditions] = useState(tc.postConditions || "");
  const [steps, setSteps] = useState(tc.steps || []);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [linkFlowId, setLinkFlowId] = useState("");
  const [addingStep, setAddingStep] = useState(false);
  const [newInstruction, setNewInstruction] = useState("");
  const [newExpectedResult, setNewExpectedResult] = useState("");
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editInstruction, setEditInstruction] = useState("");
  const [editExpectedResult, setEditExpectedResult] = useState("");
  const [results, setResults] = useState<TestCaseResultDetail[]>(tc.results || []);
  const [recordingResult, setRecordingResult] = useState(false);
  const [resultStatus, setResultStatus] = useState<"passed" | "failed">("passed");
  const [resultNotes, setResultNotes] = useState("");

  async function patch(data: Record<string, unknown>) {
    setError("");
    const res = await fetch(`/api/test-cases/${tc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error || "Failed to update");
      return false;
    }
    return true;
  }

  async function saveTitle() {
    const title = draftTitle.trim();
    if (!title || title === tc.title) { setEditingTitle(false); return; }
    if (await patch({ title })) {
      setTc((prev) => ({ ...prev, title }));
      setEditingTitle(false);
    }
  }

  async function saveDescription() {
    const desc = description.trim();
    if (desc === (tc.description || "")) return;
    if (await patch({ description: desc || null })) {
      setTc((prev) => ({ ...prev, description: desc || null }));
    }
  }

  async function saveTags() {
    const tags = tagsInput.split(",").map((t) => t.trim()).filter(Boolean);
    if (await patch({ tags })) {
      setTc((prev) => ({ ...prev, tags: JSON.stringify(tags) }));
    }
  }

  async function updateField(key: string, value: unknown, setter: (v: any) => void) {
    if (await patch({ [key]: value })) {
      setTc((prev) => ({ ...prev, [key]: value }));
      setter(value);
    }
  }

  async function savePreConditions() {
    const text = preConditions.trim();
    if (text === (tc.preConditions || "")) return;
    updateField("preConditions", text || null, setPreConditions);
  }

  async function savePostConditions() {
    const text = postConditions.trim();
    if (text === (tc.postConditions || "")) return;
    updateField("postConditions", text || null, setPostConditions);
  }

  async function updateStatus(status: string) {
    if (await patch({ status })) {
      setTc((prev) => ({ ...prev, status }));
    }
  }

  async function updatePriority(priority: string) {
    if (await patch({ priority })) {
      setTc((prev) => ({ ...prev, priority }));
    }
  }

  async function linkFlow() {
    if (!linkFlowId) return;
    if (await patch({ flowId: linkFlowId })) {
      const flow = flows.find((f) => f.id === linkFlowId);
      setTc((prev) => ({ ...prev, flowId: linkFlowId, flow: flow ? { name: flow.name } : prev.flow }));
      setLinkFlowId("");
    }
  }

  async function unlinkFlow() {
    if (await patch({ flowId: null })) {
      setTc((prev) => ({ ...prev, flowId: null, flow: undefined }));
    }
  }

  async function addStep() {
    const instruction = newInstruction.trim();
    if (!instruction) return;
    setError("");
    const res = await fetch(`/api/test-cases/${tc.id}/steps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instruction, expectedResult: newExpectedResult.trim() || null }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error || "Failed to add step");
      return;
    }
    const step = await res.json();
    setSteps((prev) => [...prev, step]);
    setNewInstruction("");
    setNewExpectedResult("");
    setAddingStep(false);
  }

  async function saveStep(stepId: string) {
    const instruction = editInstruction.trim();
    if (!instruction) return;
    setError("");
    const res = await fetch(`/api/test-cases/${tc.id}/steps/${stepId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instruction, expectedResult: editExpectedResult.trim() || null }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error || "Failed to update step");
      return;
    }
    const updated = await res.json();
    setSteps((prev) => prev.map((s) => (s.id === stepId ? updated : s)));
    setEditingStepId(null);
  }

  async function deleteStep(stepId: string) {
    const res = await fetch(`/api/test-cases/${tc.id}/steps/${stepId}`, { method: "DELETE" });
    if (res.ok || res.status === 204) {
      setSteps((prev) => withoutStep(prev, stepId));
    }
  }

  async function recordResult() {
    setError("");
    const res = await fetch(`/api/test-cases/${tc.id}/results`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: resultStatus, notes: resultNotes.trim() || null }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error || "Failed to record result");
      return;
    }
    const result = await res.json();
    setResults((prev) => [result, ...prev].slice(0, 10));
    setRecordingResult(false);
    setResultNotes("");
  }

  function timeAgo(iso: string) {
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }

  async function deleteTestCase() {
    setDeleting(true);
    const res = await fetch(`/api/test-cases/${tc.id}`, { method: "DELETE" });
    if (res.ok || res.status === 204) {
      navigate({ to: "/dashboard/test-cases" });
    } else {
      setError("Failed to delete");
      setDeleting(false);
    }
  }

  const tags = parseTags(tc.tags);

  return (
    <>

        <div className="tl-workspace tl-detail">
          <header className="tl-header tl-case-header">
            {editable && editingTitle ? (
              <div className="flex gap-3 items-center">
                <input
                  aria-label="Test case title" type="text"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") saveTitle(); if (e.key === "Escape") setEditingTitle(false); }}
                  onBlur={saveTitle}
                  autoFocus
                  maxLength={200}
                  className="tl-title-input font-display"
                />
              </div>
            ) : (
              <h1
                className="font-display text-3xl font-semibold tracking-tight text-white"
              >
                {editable ? <button type="button" className="text-left hover:text-cyan-300 transition-colors"
                  onClick={() => { setDraftTitle(tc.title); setEditingTitle(true); }}
                  title="Click to edit">{tc.title}<svg aria-hidden="true" width="17" height="17" className="ml-3 inline text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M14 5l5 5M3 16 16 3q2-2 4 0t1 3L8 20l-6 1z"/></svg></button> : tc.title}
              </h1>
            )}

            <div className="tl-case-info">
              <ItemProject kind="testCaseIds" item={tc} />
              <select
                disabled={!editable}
                value={tc.status}
                onChange={(e) => updateStatus(e.target.value)}
                aria-label="Status" title="Status"
                className={`rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest border outline-none cursor-pointer ${STATUS_STYLES[tc.status] || STATUS_STYLES.draft}`}
              >
                {VALID_STATUSES.map((s) => (
                  <option key={s} value={s} className="bg-slate-900 text-white">{s}</option>
                ))}
              </select>
              <select
                disabled={!editable}
                value={tc.priority}
                onChange={(e) => updatePriority(e.target.value)}
                aria-label="Priority" title="Priority"
                className="rounded-full bg-white/5 border border-white/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-slate-300 outline-none cursor-pointer"
              >
                {VALID_PRIORITIES.map((p) => (
                  <option key={p} value={p} className="bg-slate-900 text-white">{p}</option>
                ))}
              </select>
              {tags.map((tag) => (
                <span key={tag} className="rounded-full bg-indigo-500/10 border border-indigo-500/20 px-2.5 py-0.5 text-[10px] font-bold text-indigo-300">{tag}</span>
              ))}
            </div>
          </header>

          <nav className="tl-jumps" aria-label="Test case sections">
            <a href="#case-overview"><Icon name="doc"/>Details</a>
            <a href="#case-steps"><Icon name="case"/>Steps <b>{steps.length}</b></a>
            <a href="#case-properties"><Icon name="types"/>Properties</a>
            <a href="#case-flow"><Icon name="run"/>Linked flow</a>
            {canReview && <a href="#case-result"><Icon name="record"/>Record result</a>}
          </nav>
          {error && <p className="tl-error" role="alert">{error}</p>}

          <div className="tl-detail-grid">
            <div className="tl-stack">
          <section id="case-overview">
            <article className="panel p-0 overflow-hidden">
              <div className="border-b border-white/5 px-6 py-5 bg-white/[0.02]">
                <h2 className="font-display text-lg font-bold text-white">Details</h2>
              </div>
              <fieldset disabled={!editable} className="min-w-0 p-6 grid gap-4">
                <div className="grid gap-1">
                  <label htmlFor="tl-case-description" className="tl-label">Description</label>
                  <textarea id="tl-case-description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    onBlur={saveDescription}
                    placeholder="Describe what this test case verifies..."
                    rows={3}
                    className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                  />
                </div>
                <div className="grid gap-1">
                  <label htmlFor="tl-case-pre-conditions" className="tl-label">Pre-conditions</label>
                  <textarea id="tl-case-pre-conditions"
                    value={preConditions}
                    onChange={(e) => setPreConditions(e.target.value)}
                    onBlur={savePreConditions}
                    placeholder="Conditions that must be met before starting..."
                    rows={2}
                    className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                  />
                </div>
                <div className="grid gap-1">
                  <label htmlFor="tl-case-post-conditions" className="tl-label">Post-conditions</label>
                  <textarea id="tl-case-post-conditions"
                    value={postConditions}
                    onChange={(e) => setPostConditions(e.target.value)}
                    onBlur={savePostConditions}
                    placeholder="State of the system after test completion..."
                    rows={2}
                    className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                  />
                </div>
              </fieldset>
            </article>
          </section>

          {/* Keep the original flat editor available alongside the Qase outline. */}
          <section id="case-steps">
            <article className="panel p-0 overflow-hidden">
              <CaseSteps testCase={tc} steps={steps} setSteps={setSteps} editable={editable}>
              <fieldset disabled={!editable} className="min-w-0 p-6 grid gap-3 disabled:[&_button]:opacity-50">
                {steps.length === 0 && !addingStep ? (
                  <div className="rounded-xl border border-white/5 bg-white/5 px-6 py-8 text-center text-sm text-slate-400">
                    No manual steps. Add steps to describe what a tester should do.
                  </div>
                ) : (
                  steps.map((step, i) => (
                    <div key={step.id} className="rounded-xl border border-white/5 bg-white/[0.03] px-5 py-4">
                      {editingStepId === step.id ? (
                        <div className="grid gap-3">
                          <div className="grid gap-1">
                            <label htmlFor="tl-case-instruction" className="tl-label">Instruction</label>
                            <textarea id="tl-case-instruction"
                              value={editInstruction}
                              onChange={(e) => setEditInstruction(e.target.value)}
                              rows={2}
                              className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 resize-y"
                            />
                          </div>
                          <div className="grid gap-1">
                            <label htmlFor="tl-case-expected-result" className="tl-label">Expected Result</label>
                            <textarea id="tl-case-expected-result"
                              value={editExpectedResult}
                              onChange={(e) => setEditExpectedResult(e.target.value)}
                              rows={2}
                              placeholder="What should happen?"
                              className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                            />
                          </div>
                          <div className="flex gap-2">
                            <button type="button" onClick={() => saveStep(step.id)} className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-900 hover:bg-cyan-400 transition-colors">Save</button>
                            <button type="button" onClick={() => setEditingStepId(null)} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-bold text-slate-400 hover:bg-white/10 transition-colors">Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-4">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/5 text-xs font-bold text-slate-400">{i + 1}</span>
                          <div className="flex-1 min-w-0">
                            <p className="whitespace-pre-wrap text-sm text-white [overflow-wrap:anywhere]">{step.instruction}</p>
                            {step.expectedResult ? (
                              <p className="mt-1 whitespace-pre-wrap text-xs text-slate-400 [overflow-wrap:anywhere]">Expected: {step.expectedResult}</p>
                            ) : (
                              <p className="mt-1 text-xs text-slate-600 italic">No expected result</p>
                            )}
                          </div>
                          <div className="flex gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => { setEditingStepId(step.id); setEditInstruction(step.instruction); setEditExpectedResult(step.expectedResult || ""); }}
                              className="rounded-md p-1.5 text-slate-500 hover:bg-white/5 hover:text-slate-200 transition-colors"
                              title="Edit step"
                            >
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteStep(step.id)}
                              className="rounded-md p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400 transition-colors"
                              title="Delete step"
                            >
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}

                {addingStep ? (
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 px-5 py-4 grid gap-3">
                    <div className="grid gap-1">
                      <label htmlFor="tl-case-new-instruction" className="tl-label">Instruction</label>
                      <textarea id="tl-case-new-instruction"
                        value={newInstruction}
                        onChange={(e) => setNewInstruction(e.target.value)}
                        rows={2}
                        autoFocus
                        placeholder="What should the tester do?"
                        className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                      />
                    </div>
                    <div className="grid gap-1">
                      <label htmlFor="tl-case-new-expected-result" className="tl-label">Expected Result</label>
                      <textarea id="tl-case-new-expected-result"
                        value={newExpectedResult}
                        onChange={(e) => setNewExpectedResult(e.target.value)}
                        rows={2}
                        placeholder="What should happen?"
                        className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={addStep} disabled={!newInstruction.trim()} className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-900 hover:bg-cyan-400 transition-colors disabled:opacity-50">Add Step</button>
                      <button type="button" onClick={() => { setAddingStep(false); setNewInstruction(""); setNewExpectedResult(""); }} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-bold text-slate-400 hover:bg-white/10 transition-colors">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddingStep(true)}
                    className="rounded-xl border border-dashed border-white/10 bg-transparent px-4 py-3 text-sm font-medium text-slate-400 transition-colors hover:border-cyan-500/40 hover:bg-cyan-500/5 hover:text-cyan-400"
                  >
                    + Add Step
                  </button>
                )}
              </fieldset>
              </CaseSteps>
            </article>
          </section>

          {tc.externalId && /^qase:[A-Z]{2,10}:[1-9]\d*$/.test(tc.externalId) && (
            <QaseResults testCaseId={tc.id} externalId={tc.externalId} results={results} />
          )}

          {/* Result History */}
          {results.length > 0 && (
            <section className="tl-result-history">
              <article className="panel p-0 overflow-hidden">
                <div className="border-b border-white/5 px-6 py-5 bg-white/[0.02]">
                  <h2 className="font-display text-lg font-bold text-white">Result History</h2>
                </div>
                <div className="p-6 grid gap-3">
                  {results.map((r) => (
                    <div key={r.id} className="flex items-center justify-between rounded-xl border border-white/5 bg-white/[0.03] px-5 py-3">
                      <div className="flex items-center gap-3">
                        <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${r.status === "passed" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-rose-500/10 text-rose-400 border border-rose-500/20"}`}>
                          {r.status}
                        </span>
                        <span className="text-xs text-slate-500">{timeAgo(r.createdAt)}</span>
                        {r.notes && <span className="text-xs text-slate-400 italic truncate max-w-xs">{r.notes}</span>}
                      </div>
                      <div>
                        {r.run ? (
                          <Link to="/dashboard/runs/$id" params={{ id: r.run.id }} className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors">View Run</Link>
                        ) : (
                          <span className="text-[10px] text-slate-600 uppercase tracking-widest">Manual</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </article>
            </section>
          )}

          <div className="mt-6"><Suspense fallback={<p className="text-xs text-slate-400">Loading definition history…</p>}><DefinitionHistory entityType="test-case" entityId={tc.id} /></Suspense></div>

            </div>
            <div className="tl-stack tl-side">
          {/* Record Result */}
          {canReview && <section id="case-result">
            <article className="panel p-0 overflow-hidden">
              <div className="border-b border-white/5 px-6 py-5 bg-white/[0.02]">
                <h2 className="font-display text-lg font-bold text-white">Record Result</h2>
              </div>
              <div className="p-6">
                {recordingResult ? (
                  <div className="grid gap-4">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setResultStatus("passed")}
                        className={`flex-1 rounded-lg py-2.5 text-sm font-bold transition-colors ${resultStatus === "passed" ? "bg-emerald-500 text-white" : "border border-white/10 text-slate-400 hover:bg-white/5"}`}
                      >
                        Passed
                      </button>
                      <button
                        type="button"
                        onClick={() => setResultStatus("failed")}
                        className={`flex-1 rounded-lg py-2.5 text-sm font-bold transition-colors ${resultStatus === "failed" ? "bg-rose-500 text-white" : "border border-white/10 text-slate-400 hover:bg-white/5"}`}
                      >
                        Failed
                      </button>
                    </div>
                    <textarea
                      value={resultNotes}
                      onChange={(e) => setResultNotes(e.target.value)}
                      placeholder="Notes (optional)"
                      rows={2}
                      maxLength={500}
                      className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none focus:border-cyan-500 resize-y placeholder:text-slate-500"
                    />
                    <div className="flex gap-2">
                      <button type="button" onClick={recordResult} className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-900 hover:bg-cyan-400 transition-colors">Save Result</button>
                      <button type="button" onClick={() => { setRecordingResult(false); setResultNotes(""); }} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-bold text-slate-400 hover:bg-white/10 transition-colors">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRecordingResult(true)}
                    className="rounded-xl border border-dashed border-white/10 bg-transparent px-4 py-3 text-sm font-medium text-slate-400 transition-colors hover:border-cyan-500/40 hover:bg-cyan-500/5 hover:text-cyan-400 w-full"
                  >
                    + Record Manual Result
                  </button>
                )}
              </div>
            </article>
          </section>}

            <article id="case-properties" className="panel p-0 overflow-hidden">
              <div className="border-b px-6 py-5"><h2 className="font-display">Properties</h2></div>
              <fieldset disabled={!editable} className="min-w-0 p-6 grid gap-4">
                <div className="tl-properties">
                  <div className="grid gap-1">
                    <label htmlFor="tl-case-new-severity" className="tl-label">Severity</label>
                    <select id="tl-case-new-severity"
                      value={severity}
                      onChange={(e) => updateField("severity", e.target.value, setSeverity)}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 cursor-pointer"
                    >
                      {VALID_SEVERITIES.map((o) => <option key={o} value={o} className="bg-slate-900 text-white">{o}</option>)}
                    </select>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor="tl-case-new-type" className="tl-label">Type</label>
                    <select id="tl-case-new-type"
                      value={type}
                      onChange={(e) => updateField("type", e.target.value, setType)}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 cursor-pointer"
                    >
                      {VALID_TYPES.map((o) => <option key={o} value={o} className="bg-slate-900 text-white">{o}</option>)}
                    </select>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor="tl-case-new-layer" className="tl-label">Layer</label>
                    <select id="tl-case-new-layer"
                      value={layer}
                      onChange={(e) => updateField("layer", e.target.value, setLayer)}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 cursor-pointer"
                    >
                      {VALID_LAYERS.map((o) => <option key={o} value={o} className="bg-slate-900 text-white">{o}</option>)}
                    </select>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor="tl-case-new-behavior" className="tl-label">Behavior</label>
                    <select id="tl-case-new-behavior"
                      value={behavior}
                      onChange={(e) => updateField("behavior", e.target.value, setBehavior)}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 cursor-pointer"
                    >
                      {VALID_BEHAVIORS.map((o) => <option key={o} value={o} className="bg-slate-900 text-white">{o}</option>)}
                    </select>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor="tl-case-new-automation" className="tl-label">Automation</label>
                    <select id="tl-case-new-automation"
                      value={automationStatus}
                      onChange={(e) => updateField("automationStatus", e.target.value, setAutomationStatus)}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500 cursor-pointer"
                    >
                      {VALID_AUTOMATION_STATUSES.map((o) => <option key={o} value={o} className="bg-slate-900 text-white">{o}</option>)}
                    </select>
                  </div>
                  <div className="grid gap-1">
                    <label className="flex items-center gap-2 text-sm font-medium text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isFlaky}
                        onChange={(e) => updateField("isFlaky", e.target.checked, setIsFlaky)}
                        className="rounded border-white/20 bg-white/5 text-cyan-500 focus:ring-cyan-500/50"
                      />
                      Is Flaky
                    </label>
                  </div>
                  <div className="grid gap-1">
                    <label className="flex items-center gap-2 text-sm font-medium text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={muted}
                        onChange={(e) => updateField("muted", e.target.checked, setMuted)}
                        className="rounded border-white/20 bg-white/5 text-cyan-500 focus:ring-cyan-500/50"
                      />
                      Muted
                    </label>
                  </div>
                </div>

                <div className="grid gap-1">
                  <label htmlFor="tl-case-new-tags" className="tl-label">Tags (comma-separated)</label>
                  <input id="tl-case-new-tags"
                    type="text"
                    value={tagsInput}
                    onChange={(e) => setTagsInput(e.target.value)}
                    onBlur={saveTags}
                    placeholder="login, smoke, regression"
                    className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none focus:border-cyan-500 placeholder:text-slate-500"
                  />
                </div>
              </fieldset>
            </article>
          {/* Linked Flow */}
          <section id="case-flow">
            <article className="panel p-0 overflow-hidden">
              <div className="border-b border-white/5 px-6 py-5 bg-white/[0.02]">
                <h2 className="font-display text-lg font-bold text-white">Linked Flow</h2>
              </div>
              <fieldset disabled={!editable} className="min-w-0 p-6">
                {tc.flowId && tc.flow ? (
                  <div className="flex items-center justify-between rounded-xl border border-cyan-500/20 bg-cyan-500/5 px-5 py-4">
                    <div>
                      <strong className="text-white">{tc.flow.name}</strong>
                      <p className="mt-1 text-xs text-slate-400">Automated flow linked as implementation</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Link
                        to="/dashboard/flows/$id"
                        params={{ id: tc.flowId }}
                        className="inline-flex items-center rounded-lg border border-cyan-500/30 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25 hover:text-cyan-200 transition-colors"
                      >
                        View Flow
                      </Link>
                      <button
                        type="button"
                        onClick={unlinkFlow}
                        className="inline-flex items-center rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-300 hover:bg-rose-500/10 hover:border-rose-500/30 hover:text-rose-300 transition-colors"
                      >
                        Unlink
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-3">
                    <select
                      value={linkFlowId}
                      onChange={(e) => setLinkFlowId(e.target.value)}
                      title="Select a flow to link"
                      className="flex-1 rounded-xl border border-white/10 bg-slate-900 px-4 py-3 text-sm text-white outline-none focus:border-cyan-500"
                    >
                      <option value="" className="bg-slate-900 text-white">Select a flow to link...</option>
                      {flows.map((f) => (
                        <option key={f.id} value={f.id} className="bg-slate-900 text-white">{f.name} ({f.stepCount} steps)</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={linkFlow}
                      disabled={!linkFlowId}
                      className="rounded-xl border border-white/10 bg-white/10 px-5 py-3 text-sm font-bold text-white transition-all hover:bg-white/20 disabled:opacity-50"
                    >
                      Link Flow
                    </button>
                  </div>
                )}
              </fieldset>
            </article>
          </section>

            </div>
          </div>
          {/* Danger Zone */}
          {editable && can(user?.activeWorkspace, "cases:delete") && <section className="tl-delete">
            {confirmDelete ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-6 py-5 flex items-center justify-between">
                <p className="text-sm text-rose-400">Delete this test case and all its steps? This cannot be undone.</p>
                <div className="flex gap-2">
                  <button type="button" onClick={deleteTestCase} disabled={deleting} className="rounded-lg bg-rose-500 px-4 py-2 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-50">
                    {deleting ? "Deleting…" : "Confirm Delete"}
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-lg border border-white/10 px-4 py-2 text-xs font-bold text-slate-400 hover:bg-white/10">Cancel</button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="rounded-xl border border-rose-500/20 bg-transparent px-5 py-3 text-sm font-bold text-rose-400 transition-all hover:bg-rose-500/10"
              >
                Delete Test Case
              </button>
            )}
          </section>}
        </div>
    </>
  );
}
