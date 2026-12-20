import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { flowFragmentsQueryOptions, flowsQueryOptions } from "@/lib/api";
import type { FlowStep } from "./FlowDetailClient";

type Props = {
  flowId: string;
  setupSteps: FlowStep[];
  teardownSteps: FlowStep[];
  fragmentIds: string[];
  dependencies: string[];
  networkMocks: Array<Record<string, unknown>>;
};

export default function FlowCompositionTab(props: Props) {
  const queryClient = useQueryClient();
  const { data: fragments = [] } = useQuery(flowFragmentsQueryOptions());
  const { data: flows = [] } = useQuery(flowsQueryOptions());
  const [fragmentIds, setFragmentIds] = useState(props.fragmentIds);
  const [dependencies, setDependencies] = useState(props.dependencies);
  const [setup, setSetup] = useState(JSON.stringify(props.setupSteps, null, 2));
  const [teardown, setTeardown] = useState(JSON.stringify(props.teardownSteps, null, 2));
  const [mocks, setMocks] = useState(JSON.stringify(props.networkMocks, null, 2));

  const save = useMutation({
    mutationFn: async () => {
      const response = await fetch(`/api/flows/${props.flowId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fragmentIds,
          dependencies,
          setupSteps: JSON.parse(setup),
          teardownSteps: JSON.parse(teardown),
          networkMocks: JSON.parse(mocks),
        }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "Could not save composition");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["flows", props.flowId] }),
  });

  function toggle(current: string[], id: string, enabled: boolean): string[] {
    return enabled ? [...current, id] : current.filter((item) => item !== id);
  }

  return (
    <div className="grid gap-5 p-6 xl:grid-cols-2">
      <section className="rounded-xl border border-white/[0.07] bg-black/15 p-5">
        <h3 className="font-display text-sm font-bold text-white">Reusable fragments</h3>
        <p className="mt-1 text-xs text-slate-500">Fragments execute after setup and before the recorded flow.</p>
        <div className="mt-4 max-h-52 space-y-2 overflow-auto">
          {fragments.map((fragment) => (
            <label key={fragment.id} className="flex items-start gap-3 rounded-lg border border-white/[0.06] px-3 py-3 text-xs text-slate-300">
              <input type="checkbox" checked={fragmentIds.includes(fragment.id)} onChange={(event) => setFragmentIds(toggle(fragmentIds, fragment.id, event.target.checked))} className="mt-0.5 accent-cyan-400" />
              <span><strong className="font-medium text-white">{fragment.name}</strong><span className="mt-1 block text-[10px] text-slate-600">v{fragment.version} · {fragment.steps.length} steps</span></span>
            </label>
          ))}
          {!fragments.length && <p className="text-xs text-slate-600">Create fragments in Quality Center → Test library.</p>}
        </div>
      </section>

      <section className="rounded-xl border border-white/[0.07] bg-black/15 p-5">
        <h3 className="font-display text-sm font-bold text-white">Flow dependencies</h3>
        <p className="mt-1 text-xs text-slate-500">Selected flows run in order before this flow.</p>
        <div className="mt-4 max-h-52 space-y-2 overflow-auto">
          {flows.filter((flow) => flow.id !== props.flowId).map((flow) => (
            <label key={flow.id} className="flex items-center gap-3 rounded-lg border border-white/[0.06] px-3 py-3 text-xs text-slate-300">
              <input type="checkbox" checked={dependencies.includes(flow.id)} onChange={(event) => setDependencies(toggle(dependencies, flow.id, event.target.checked))} className="accent-cyan-400" />
              <span className="min-w-0 flex-1 truncate">{flow.name}</span><span className="font-mono text-[10px] text-slate-600">{flow.stepCount} steps</span>
            </label>
          ))}
        </div>
      </section>

      <JsonEditor label="Setup steps" hint="Runs before dependencies and fragments." value={setup} onChange={setSetup} />
      <JsonEditor label="Teardown steps" hint="Runs after the primary flow, even for reusable cleanup paths." value={teardown} onChange={setTeardown} />
      <div className="xl:col-span-2"><JsonEditor label="Network mocks" hint={'Playwright URL patterns: [{"url":"**/api/plans","status":200,"body":{"plans":[]}}]'} value={mocks} onChange={setMocks} /></div>

      <div className="flex items-center justify-end gap-3 xl:col-span-2">
        {save.error && <span className="text-xs text-rose-300">{save.error.message}</span>}
        {save.isSuccess && <span className="text-xs text-emerald-300">Composition saved</span>}
        <button type="button" onClick={() => save.mutate()} disabled={save.isPending} className="rounded-lg bg-cyan-400 px-5 py-2.5 text-xs font-bold text-slate-950 disabled:opacity-40">{save.isPending ? "Saving…" : "Save composition"}</button>
      </div>
    </div>
  );
}

function JsonEditor({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="grid gap-2 rounded-xl border border-white/[0.07] bg-black/15 p-5">
      <span className="font-display text-sm font-bold text-white">{label}</span>
      <span className="text-[11px] text-slate-500">{hint}</span>
      <textarea value={value} onChange={(event) => onChange(event.target.value)} rows={9} spellCheck={false} className="mt-2 rounded-lg border border-white/10 bg-[#07080b] p-3 font-mono text-[11px] leading-5 text-slate-300 outline-none focus:border-cyan-400" />
    </label>
  );
}
