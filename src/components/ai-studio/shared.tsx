import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { aiProviders, type AIStatus } from "@/lib/ai-settings";
import type { Candidate, SourceCase } from "@/lib/ai-studio";
import { fetchJson } from "@/lib/fetch-json";

export const panel = "work-panel min-w-0 space-y-4 rounded-xl border border-white/10 bg-white/[0.02] p-4";
export const field = "work-field block w-full min-w-0 rounded-lg border border-white/15 bg-slate-950/50 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-cyan-300";
export const button = "work-control inline-flex items-center justify-center rounded-lg border border-white/15 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50";
export const primary = "work-control work-primary inline-flex items-center justify-center rounded-lg bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-50";
export const message = (error: unknown) => error instanceof Error ? error.message : "Request failed. Try again.";

export function useDestination(workspaceId: string) {
  const query = useQuery({
    queryKey: ["ai-status", workspaceId],
    queryFn: ({ signal }) => fetchJson<AIStatus>("/api/ai/status", { signal, cache: "no-store", headers: { "X-Workspace": workspaceId } }),
    retry: false, staleTime: 0,
  });
  const status = query.data;
  const target = !query.isError && status?.provider && status.model
    ? { workspaceId, provider: status.provider, model: status.model } : undefined;
  return { target, name: target ? aiProviders[target.provider].name + " · " + target.model : "",
    issue: query.isPending ? "Checking the AI connection…" : query.isError ? "Unable to verify the AI connection."
      : !target ? "Connect a provider in workspace AI settings to generate previews." : "" };
}

export function Disclosure({ destination, data }: { destination: ReturnType<typeof useDestination>; data: string }) {
  return <p className="rounded-lg border border-cyan-300/20 bg-cyan-400/5 p-3 text-sm text-slate-300">
    {destination.issue || <>Generating sends {data} to <strong className="break-words text-cyan-200">{destination.name}</strong>.
    {" "}Common credentials are masked. Remove sensitive information first. Review output before use.</>}
  </p>;
}

export function preview<T>(input: { workspaceId: string } & Record<string, unknown>) {
  return fetchJson<T>("/api/ai-studio/preview", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Workspace": input.workspaceId }, body: JSON.stringify(input),
  });
}

export function Warnings({ items }: { items: string[] }) {
  return items.length ? <ul className="list-disc space-y-1 rounded-lg border border-amber-300/20 bg-amber-400/5 py-3 pl-7 pr-3 text-sm text-amber-200">
    {items.map((v, i) => <li key={i}>{v}</li>)}
  </ul> : null;
}

export type Review = { draft: Candidate; saved?: string; rejected?: boolean; error?: string; saving?: boolean };

export function ReviewDraft({ workspaceId, review, update, original }: {
  workspaceId: string; original?: SourceCase; review: Review; update: (next: Review) => void;
}) {
  const client = useQueryClient();
  const { draft, saving, error, saved, rejected } = review;
  const [confirm, setConfirm] = useState(false);
  const { title, steps } = draft;
  if (saved) return <div className={panel} role="status">Saved a separate draft.{" "}
    <Link className="text-cyan-200 underline" to="/dashboard/test-cases/$id" params={{ id: saved }}>{title} ↗</Link>
  </div>;
  if (rejected) return <div className={panel}>Skipped “{title}” · <button type="button" className="text-cyan-200 underline" onClick={() => update({ draft })}>Restore</button></div>;
  function change(next: Candidate) { update({ draft: next }); setConfirm(false); }
  async function save() {
    update({ draft, saving: true });
    try {
      const result = await fetchJson<{ id: string }>("/api/test-cases", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify({ workspaceId, title, status: "draft", steps }),
      });
      update({ draft, saved: result.id });
      void client.invalidateQueries({ queryKey: ["case-library"] });
      void client.invalidateQueries({ queryKey: ["test-cases"] });
    } catch (cause) { update({ draft, error: message(cause) }); }
  }
  return <article className={panel}>
    <div className={original ? "grid min-w-0 gap-5 md:grid-cols-2" : ""}>
      {original && <section className="min-w-0 space-y-3 break-words">
        <h4 className="font-semibold text-slate-300">Original · {original.steps.length} {original.steps.length === 1 ? "step" : "steps"}</h4>
        <Link className="text-cyan-200 underline" to="/dashboard/test-cases/$id" params={{ id: original.id }} target="_blank">{original.title} ↗</Link>
        <ol className="list-decimal space-y-3 pl-5">
          {original.steps.map((step, i) => <li key={i} className="whitespace-pre-wrap">{step.instruction}
            {step.expectedResult && <p className="mt-1 text-slate-400">Expected · {step.expectedResult}</p>}</li>)}
        </ol>
      </section>}
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <legend className="font-semibold text-white">Proposed draft · {steps.length} {steps.length === 1 ? "step" : "steps"}</legend>
        <label className="block text-slate-300">Title
          <input className={field} maxLength={200} value={title} onChange={e => change({ ...draft, title: e.target.value })} />
        </label>
        {steps.map((step, i) => <div className="space-y-2 border-t border-white/10 pt-2" key={i}>
          <div className="flex justify-between text-xs text-slate-400"><span>Step {i + 1}</span>
            <button type="button" disabled={steps.length < 2} className="hover:text-rose-200 disabled:opacity-50"
              onClick={() => change({ title, steps: steps.filter((_, j) => i !== j) })}>Remove</button>
          </div>
          {(["instruction", "expectedResult"] as const).map(key => <textarea key={key} className={field}
            aria-label={"Step " + (i + 1) + (key === "instruction" ? " instruction" : " expected result")}
            placeholder={key === "instruction" ? "Instruction" : "Expected result (optional)"} rows={2}
            value={step[key] ?? ""} onChange={e => change({ title, steps: steps.map((s, j) => i === j ? { ...s, [key]: e.target.value } : s) })} />)}
        </div>)}
        <button type="button" className={button} onClick={() => change({ title, steps: [...steps, { instruction: "", expectedResult: null }] })}>+ Add step</button>
      </fieldset>
    </div>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-4">
      <button type="button" className={primary} disabled={saving || !title.trim() || title.length > 200 || steps.some(s => !s.instruction.trim())}
        onClick={() => void save()}>{saving ? "Saving…" : "Approve & save draft"}</button>
      <button type="button" className={button} disabled={saving} onClick={() => confirm ? update({ draft, rejected: true }) : setConfirm(true)}>{confirm ? "Confirm skip" : "Skip"}</button>
      {original && <span className="text-xs text-slate-400">The original stays unchanged.</span>}
    </div>
  </article>;
}
