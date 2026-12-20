import { useDraftProject, ProjectSelect } from "@/components/Projects";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { apiQueryKeys } from "@/lib/api";
import { ApiCollectionImport, ApiStepEditor } from "./flow-detail/ApiStepEditor";
import type { ApiRequestDefinition, FlowStep } from "@/lib/runner/types";

export default function ApiFlowCreateDialog({ onClose, workspaceId }: { onClose: () => void; workspaceId?: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [creationProject, setCreationProject] = useDraftProject();
  const [name, setName] = useState("API health check");
  const [api, setApi] = useState<ApiRequestDefinition>({ method: "GET", url: "https://api.example.com/health", assertions: { status: 200 } });
  const [imported, setImported] = useState<FlowStep[] | null>(null);
  const [reviewIndex, setReviewIndex] = useState(0);
  const current = imported?.[reviewIndex];
  const [operation, setOperation] = useState<FlowStep | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  function importSteps(steps: FlowStep[]) {
    setError("");
    const step = steps[0];
    if (steps.length === 1 && step.api?.assertions?.soapFault) {
      setImported(null);
      setOperation(step);
      setApi(step.api);
      if (!name.trim() || name === "API health check" || name === operation?.text_content) {
        setName(step.text_content || "SOAP request");
      }
    } else {
      setReviewIndex(0);
      setImported(steps);
    }
  }
  async function create() {
    setSaving(true); setError("");
    try {
      const steps = imported ?? [operation ? { ...operation, api, url: api.url }
        : { id: crypto.randomUUID(), action: "api", api, selector: "", tag_name: "", timestamp: Date.now(), url: api.url, source: "api" }];
      const response = await fetch("/api/flows", { method: "POST", headers: { "Content-Type": "application/json", ...(workspaceId ? {"X-Workspace": workspaceId} : {}) }, body: JSON.stringify({ projectId: creationProject, name, source: "api", steps }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not create API test.");
      await queryClient.invalidateQueries({ queryKey: apiQueryKeys.flows.all });
      onClose();
      await navigate({ to: "/dashboard/flows/$id", params: { id: result.id } });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create API test."); }
    finally { setSaving(false); }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/75 p-4" role="dialog" aria-modal="true" aria-labelledby="api-create-title" onKeyDown={(event) => { if (event.key === "Escape" && !saving) onClose(); }}><div className="my-6 max-h-[90vh] w-full min-w-0 max-w-3xl overflow-auto rounded-2xl border border-white/10 bg-[#101218] p-4 shadow-2xl sm:p-6">
    <div className="flex items-start justify-between gap-4"><div><h2 id="api-create-title" className="font-display text-xl font-bold text-white">New API test</h2><p className="mt-1 text-xs text-slate-400">Build a request or import a collection. Add browser steps later for a complete user journey.</p></div><button type="button" onClick={onClose} disabled={saving} className="text-sm text-slate-400">Close</button></div>
<ProjectSelect value={creationProject} onChange={setCreationProject} />
    <label className="mb-4 mt-5 grid gap-2 text-xs text-slate-400">Test name<input autoFocus className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-white" value={name} onChange={(event) => setName(event.target.value)} /></label>
    <ApiCollectionImport onImport={importSteps} onPendingChange={setChoosing} />
    {!choosing && (imported && current?.api ? <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm font-medium text-sky-300">
          {imported.length === 1 ? "1 imported request ready." : imported.length + " imported requests ready."}
        </p>
        <button type="button" className="py-1 text-xs text-slate-300 underline underline-offset-4" onClick={() => setImported(null)}>Use request builder</button>
      </div>
      <label className="grid min-w-0 gap-1.5 text-xs text-slate-400">Review each request before creating the test
        <select aria-label="Imported request" value={reviewIndex} onChange={event => setReviewIndex(Number(event.target.value))}
          className="w-full min-w-0 rounded-lg border border-white/15 bg-black/20 px-3 py-2 text-sm text-white">
          {imported.map((step, index) => <option key={step.id} value={index}>
            {index + 1}. {step.api?.method} · {step.text_content || "Request"}
          </option>)}
        </select>
      </label>
      <ApiStepEditor key={current.id} api={current.api} onChange={request => setImported(previous =>
        previous && previous.map(step => step.id === current.id ? { ...step, api: request, url: request.url } : step))} />
    </div> : <ApiStepEditor api={api} onChange={setApi} />)}
    {error && <p role="alert" className="mt-4 text-sm text-rose-300">{error}</p>}
    <div className="mt-5 flex justify-end gap-3"><button type="button" disabled={saving} onClick={onClose} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-slate-300">Cancel</button><button type="button" disabled={saving || choosing || !name.trim()} onClick={create} className="rounded-lg bg-sky-400 px-5 py-2 text-sm font-bold text-slate-950 disabled:opacity-40">{saving ? "Creating…" : "Create API test"}</button></div>
  </div></div>;
}
