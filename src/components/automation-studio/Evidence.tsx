import { useState, type ReactNode } from "react";
import type { Comparison, Dependencies, Named, RunSummary } from "@/lib/automation-studio";
import { base, button, Field, Heading, input, link, Notice, panel, useData } from "./ui";

const time = (ms: number | null) => ms === null ? "—" : ms.toLocaleString() + " ms";
function delta(a?: number | null, b?: number | null) {
  return a == null || b == null ? "—" : (b > a ? "+" : "") + time(b - a);
}
function describe(run: RunSummary) {
  return [run.flow.name, run.environment, run.browser, run.status, new Date(run.createdAt).toLocaleString(), run.id.slice(-6)].join(" · ");
}
export function CompareRuns() {
  const runs = useData<RunSummary[]>(base + "/runs");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const selected = runs.data?.find(run => run.id === first);
  const choices = runs.data?.filter(run => run.id !== first && run.flowId === selected?.flowId);
  const compare = useData<Comparison>(base + "/runs/" + first + "/compare/" + second, !!first && !!second);
  const [a, b] = compare.data?.runs ?? [];
  return <div className={panel}>
    <Heading>Compare environments</Heading>
    <p>Choose a baseline from the latest 200 finished runs, then a second run of that flow. Quality includes retries. Timings are for the selected attempts.</p>
    <Notice error={runs.error ?? compare.error} loading={runs.isLoading || compare.isLoading} />
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Baseline run"><select className={input} value={first} onChange={e => { setFirst(e.target.value); setSecond(""); }}>
        <option value="">Choose a run</option>{runs.data?.map(run => <option key={run.id} value={run.id}>{describe(run)}</option>)}
      </select></Field>
      <Field label="Comparison run"><select className={input} value={second} disabled={!first} onChange={e => setSecond(e.target.value)}>
        <option value="">Choose another run</option>{choices?.map(run => <option key={run.id} value={run.id}>{describe(run)}</option>)}
      </select></Field>
      {compare.data?.runs.map(run => <div key={run.id} className="space-y-1 rounded-lg border border-white/10 p-4">
        <a className={link} href={"/dashboard/runs/" + run.id}>{run.environment} · {run.browser} ↗</a>
        <p className="text-white">{run.status} · {time(run.duration)}</p>
        <p>Quality {run.verdict} {run.effectiveRunId !== run.id &&
          <a className={link} href={"/dashboard/runs/" + run.effectiveRunId}>after retry ↗</a>}</p>
      </div>)}
    </div>
    {runs.data && !runs.data.length && <p>No finished runs yet.</p>}
    {first && choices && !choices.length && <p>No other recent runs for this flow. Run it again in another environment.</p>}
    {a && b && <>
      <p className="text-slate-200">Duration change {delta(a.duration, b.duration)}</p>
      {(a.environmentId ?? a.environment) === (b.environmentId ?? b.environment) && <p>Both runs use the same environment.</p>}
      {(a.browser !== b.browser || a.definitionRevisionId !== b.definitionRevisionId) && <p className="text-amber-300">Browser or flow revision differs. This may affect the comparison.</p>}
      {!compare.data?.steps.length ? <p>No step results were recorded.</p> : <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr>{["Step", "Baseline", "Comparison", "Duration change"].map(key => <th className="py-3 pr-4" key={key}>{key}</th>)}</tr></thead>
          <tbody>{compare.data.steps.map(({ id, before, after }, i) => <tr key={id} className="border-t border-white/10">
            <th className="py-3 pr-3 font-medium text-slate-200">{i + 1}. {before?.action ?? after?.action}
              {before && after && before.action !== after.action && " → " + after.action}</th>
            {[before, after].map((step, index) => <td key={index} className={"py-2 pr-3 " + (step?.status === "failed" ? "text-rose-300" : "")}>
              {step ? <>{step.status} {step.http && "HTTP " + step.http}<br />{time(step.duration)}</> : "—"}</td>)}
            <td>{delta(before?.duration, after?.duration)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
  </div>;
}

function Branch({ title, children }: { title: string; children: ReactNode }) {
  return <div className="relative min-w-0 pl-4 before:absolute before:left-0 before:top-3 before:w-3 before:border-t before:border-cyan-400/40">
    <h4 className="font-medium text-white">{title}</h4>
    <ul className="mt-2 space-y-2 break-words border-l border-white/15 pl-3">{children}</ul>
  </div>;
}
export function DependencyMap() {
  const [id, select] = useState("");
  const flows = useData<Named[]>(base + "/flows");
  const map = useData<Dependencies>(base + "/flows/" + id + "/dependencies", !!id);
  const data = map.data;
  const flowNode = (flow: Named) => <li key={flow.id}><button className={link} onClick={() => select(flow.id)}>{flow.name} →</button></li>;
  return <div className={panel}>
    <Heading>Flow dependencies</Heading>
    <p>Follow a flow to explore its direct connections. API services show origins only.</p>
    <Notice loading={flows.isLoading || map.isLoading} error={flows.error ?? map.error} />
    <Field label="Flow"><select className={input} value={id} onChange={e => select(e.target.value)}>
      <option value="">Choose a flow</option>{flows.data?.map(flow => <option key={flow.id} value={flow.id}>{flow.name}</option>)}
    </select></Field>
    {flows.data && !flows.data.length && <p>Create a flow to see its connections.</p>}
    {data && <>
      <div className="flex flex-wrap items-center gap-3">
        <a href={"/dashboard/flows/" + data.flow.id} className="break-words rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-4 py-3 font-medium text-cyan-300">{data.flow.name} ↗</a>
        <button className={button} onClick={() => void map.refetch()}>Refresh</button>
      </div>
      <div className="ml-4 grid gap-y-5 border-l border-cyan-400/40 py-3 md:grid-cols-2">
        <Branch title="Prerequisite flows">{data.prerequisites.length ? data.prerequisites.map(flowNode) : <li>None</li>}</Branch>
        <Branch title="Dependent flows">{data.consumers.length ? data.consumers.map(flowNode) : <li>None</li>}</Branch>
        <Branch title="API services">{data.services.length ? data.services.map(origin => <li key={origin}>{origin}</li>) : <li>None</li>}</Branch>
        <Branch title="Flow fragments">{data.fragments.length ? data.fragments.map(f => <li key={f.id}>{f.name}</li>) : <li>None</li>}</Branch>
        <Branch title="Suites and datasets">{data.suites.length ? data.suites.map(suite => <li key={suite.id}>
          <a className={link} href={"/dashboard/suites/" + suite.id}>{suite.name}</a>
          {suite.dataset && <div className="pl-3">↳ Dataset · {suite.dataset.name}</div>}
        </li>) : <li>None</li>}</Branch>
        <Branch title="Cases and shared steps">{data.cases.length ? data.cases.map(test => <li key={test.id}>
          <a className={link} href={"/dashboard/test-cases/" + test.id}>{test.name}</a>
          {test.shared.map(group => <div className="pl-3" key={group.id}>↳ Shared step · {group.name}</div>)}
        </li>) : <li>None</li>}</Branch>
      </div>
    </>}
  </div>;
}
