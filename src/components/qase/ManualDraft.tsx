import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { aiProviders, type AIStatus } from "@/lib/ai-settings";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import type { TestCaseDetail } from "@/lib/types";
import { canManage, field, hint, primary, secondary } from "./shared";

type DraftStep = { instruction: string; expectedResult: string | null };
type Preview = { steps: DraftStep[]; warnings: string[] };
type Props = { testCase: TestCaseDetail; reference: string };

export default function ManualDraft({ testCase, reference }: Props) {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<"preview" | "save">();
  const [title, setTitle] = useState(() => ("Manual · " + testCase.title).slice(0, 200));
  const [preview, setPreview] = useState<Preview>();
  const [savedId, setSavedId] = useState<string>();
  const [error, setError] = useState("");
  const status = useQuery({
    queryKey: ["manual-preview", "status", workspace?.id],
    queryFn: ({ signal }) => fetchJson<AIStatus>("/api/ai/status", { signal, cache: "no-store" }),
    enabled: open && !!workspace && !preview,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const provider = status.data?.provider;
  const busy = !!pending;
  const steps = preview?.steps ?? [];

  function update(index: number, change: Partial<DraftStep>) {
    if (preview) setPreview({ ...preview, steps: steps.map((s, i) => i === index ? { ...s, ...change } : s) });
  }

  async function generate() {
    if (busy || !provider || !workspace) return;
    setError("");
    setPending("preview");
    try {
      const result = await fetchJson<Preview>("/api/test-cases/" + testCase.id + "/manual-preview", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: workspace.id, provider }),
      });
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to generate a preview.");
      void status.refetch();
    } finally { setPending(undefined); }
  }

  async function save() {
    if (busy || savedId || !preview || !workspace) return;
    setPending("save");
    setError("");
    try {
      const draft = await fetchJson<{ id: string }>("/api/test-cases", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(), workspaceId: workspace.id, priority: testCase.priority, status: "draft",
          description: "Manual draft based on Qase " + reference + ". Review the steps before running this case.",
          steps,
        }),
      });
      setSavedId(draft.id);
      void cache.invalidateQueries({ queryKey: ["test-cases"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not confirm the save. Check the test library before trying again.");
    } finally { setPending(undefined); }
  }

  return <div className="border-t border-white/10 bg-white/[0.02] px-4 py-4 sm:px-6">
    {savedId ? <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-emerald-300">Manual draft saved separately.</span>
      <Link className="font-semibold text-cyan-200 hover:underline" to="/dashboard/test-cases/$id" params={{ id: savedId }}>Open manual draft</Link>
    </div> : <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[min(100%,14rem)] flex-1">
          <h3 className="text-sm font-semibold text-white">{preview ? "Review manual draft" : "AI-assisted manual draft"}</h3>
          <p className={hint}>{preview ? "Verify every suggestion. Saving creates a separate draft and leaves the imported case unchanged." : "Turn imported steps into a separate case for a tester to follow."}</p>
        </div>
        <button type="button" className={secondary} disabled={busy}
          onClick={() => { setOpen(!open); setError(""); }} aria-expanded={open}>
          {open ? "Collapse" : preview ? "Review draft" : "Draft manual steps"}
        </button>
      </div>
      {open && <div className="mt-4 grid min-w-0 gap-3 text-sm text-slate-300">
        {preview ? <>
          {preview.warnings.length > 0 && <ul className="list-disc space-y-1 rounded-lg border border-amber-400/20 bg-amber-400/5 py-3 pl-7 pr-3 text-xs leading-5 text-amber-200 [overflow-wrap:anywhere]">
            {preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>}
          <label className="grid gap-1.5">Draft title
            <input value={title} maxLength={200} disabled={busy} className={field} onChange={e => setTitle(e.target.value)} />
          </label>
          <ol className="max-h-[55dvh] divide-y divide-white/10 overflow-y-auto overscroll-contain rounded-lg border border-white/10">
            {steps.map((step, i) => <li key={i} className="grid gap-3 p-3 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1.5 text-xs">Instruction {i + 1}
                <textarea aria-label={"Instruction " + (i + 1)} className={field} value={step.instruction} rows={3} disabled={busy} onChange={e => update(i, { instruction: e.target.value })} />
              </label>
              <label className="grid min-w-0 gap-1.5 text-xs">Expected result {i + 1}
                <textarea aria-label={"Expected result " + (i + 1)} className={field} value={step.expectedResult ?? ""} rows={3} placeholder="Add a verified outcome" disabled={busy} onChange={e => update(i, { expectedResult: e.target.value })} />
              </label>
              <button type="button" className="justify-self-start text-xs! text-slate-400 hover:text-rose-300 sm:col-span-2"
                disabled={busy || steps.length === 1} onClick={() => setPreview({ ...preview, steps: steps.filter((_, n) => i !== n) })}>Remove step {i + 1}</button>
            </li>)}
          </ol>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={secondary + " mr-auto"} disabled={busy || steps.length >= 50}
              onClick={() => setPreview({ ...preview, steps: [...steps, { instruction: "", expectedResult: null }] })}>Add draft step</button>
            <button type="button" className={secondary} disabled={busy} onClick={() => {
              setPreview(undefined); setOpen(false); setError(""); setTitle(("Manual · " + testCase.title).slice(0, 200));
            }}>Discard preview</button>
            <button type="button" className={primary} disabled={busy || !title.trim() || !steps.length || steps.some(s => !s.instruction.trim())}
              onClick={save}>{pending === "save" ? "Saving…" : "Save manual draft"}</button>
          </div>
        </> : status.isPending ? <p role="status">Checking AI settings…</p> : status.isError ?
          <p role="alert">Unable to check AI settings. <button type="button" className={secondary} onClick={() => void status.refetch()}>Retry</button></p> :
          !provider ? <p>AI is unavailable. {workspace && canManage(workspace)
            ? <a href="/dashboard/settings?tab=ai" className="text-cyan-200 hover:underline">Configure an AI provider</a>
            : "Ask a workspace administrator to enable an AI provider."}</p> :
          <>
            <p>Generating a preview sends the saved title, step instructions and expected results to <strong className="text-white">{aiProviders[provider].name}</strong>. Review the source for sensitive information first. You decide what to save.</p>
            <button type="button" className={primary + " justify-self-start"} disabled={busy || status.isFetching} onClick={generate}>
              {pending === "preview" ? "Generating preview…" : "Generate preview"}
            </button>
          </>}
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      </div>}
    </>}
  </div>;
}
