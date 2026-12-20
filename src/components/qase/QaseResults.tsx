import { can } from "@/lib/permissions";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import type { TestCaseResultDetail } from "@/lib/types";
import { canManage, field, hint, primary, qasePost, secondary, settingsUrl, useQase } from "./shared";

type Destination = { resultId: string; runId: number };
type Publication = Destination & { status: "sent" | "pending" | "unknown" };
type Delivery = { connected: boolean; publications: Publication[] };
type Props = { testCaseId: string; externalId: string; results: TestCaseResultDetail[] };

function describe(result: TestCaseResultDetail) {
  return [result.status === "passed" ? "Passed" : "Failed", result.run ? "Automated" : "Manual",
    new Date(result.createdAt).toLocaleString()].join(" · ");
}

export function QaseResults({ testCaseId, externalId, results }: Props) {
  const { workspace, connection, query } = useQase();
  const [, code, caseId] = externalId.split(":");
  const key = ["qase", workspace?.id, "publications", testCaseId, externalId];
  const delivery = useQuery({
    queryKey: key,
    enabled: !!workspace,
    queryFn: ({ signal }) => fetchJson<Delivery>("/api/qase/cases/" + encodeURIComponent(testCaseId) + "/publications", { signal }),
    staleTime: 0,
    retry: false,
  });
  const eligible = results.filter(result => result.status === "passed" || result.status === "failed");
  const connected = connection?.enabled && connection.code === code && delivery.data?.connected;
  const loading = query.isFetching || delivery.isFetching;
  const error = query.error || delivery.error;
  const reference = code + "-" + caseId;
  return <section aria-label="Qase results" className="panel mt-6 grid min-w-0 gap-4 p-4 sm:p-6 [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="font-display text-lg font-bold text-white">Qase results</h2>
      <span className="font-mono text-sm text-cyan-200">{reference}</span>
      {connection?.code === code && <span className={hint}>{connection.title}</span>}
    </header>
    {error ? <div role="alert" className="text-sm text-rose-300">{error.message}
      <button type="button" className={secondary + " ml-2"} disabled={loading}
        onClick={() => { void query.refetch(); void delivery.refetch(); }}>Check again</button>
    </div> : !workspace || query.isPending || !delivery.data
      ? <p role="status" className={hint}>Checking delivery history…</p>
      : !connected ? <div className="text-sm leading-6 text-slate-300">
        {connection && connection.code !== code
          ? <p>This case belongs to {code}. The connected project is {connection.code}.</p>
          : <p>Connect and enable project {code} to publish a result.</p>}
        {canManage(workspace) && <a className="text-cyan-300 hover:underline" href={settingsUrl}>Manage Qase in Integrations →</a>}
      </div>
      : !can(workspace, "runs:review") ? <p className={hint}>Publishing requires permission to review runs.</p>
      : !eligible.length ? <p className={hint}>Record a passed or failed result to publish it to a Qase run.</p>
      : <Publisher key={[workspace.id, testCaseId, externalId, connection.updatedAt, eligible[0].id].join("/")}
          workspaceId={workspace.id} testCaseId={testCaseId} code={code} reference={reference} results={eligible}
          publications={delivery.data.publications} loading={loading} />}
    {!!delivery.data?.publications.length && <ul aria-label="Qase delivery history" className="max-h-56 divide-y divide-white/10 overflow-y-auto border-t border-white/10">
      {delivery.data.publications.map(receipt => {
        const result = eligible.find(item => item.id === receipt.resultId);
        return <li key={receipt.resultId + "/" + receipt.runId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
          <span className={receipt.status === "sent" ? "text-emerald-300" : "text-amber-200"}>
            {receipt.status === "sent" ? "Sent to run" : receipt.status === "pending" ? "Pending for run" : "Delivery unknown for run"} #{receipt.runId}
          </span>
          {result && <span className={hint}>{describe(result)}</span>}
          {receipt.status !== "sent" && <p className="basis-full text-xs leading-5 text-amber-200">Check this run in Qase. Do not send the result again.</p>}
        </li>;
      })}
    </ul>}
  </section>;
}

function Publisher({ workspaceId, testCaseId, code, reference, results, publications, loading }: {
  workspaceId: string; testCaseId: string; code: string; reference: string; results: TestCaseResultDetail[];
  publications: Publication[]; loading: boolean;
}) {
  const client = useQueryClient();
  const [resultId, setResultId] = useState(results[0].id);
  const [run, setRun] = useState("");
  const [review, setReview] = useState<Destination | null>(null);
  const publish = useMutation({
    retry: false,
    mutationFn: (destination: Destination) => qasePost<{ status: "sent"; duplicate: boolean }>(
      "publish", { testCaseId, code, ...destination },
    ),
    onSettled: () => {
      setReview(null);
      return client.invalidateQueries({ queryKey: ["qase", workspaceId, "publications", testCaseId] });
    },
  });
  const selected = results.find(result => result.id === resultId);
  const runId = Number(run);
  const validRun = /^[1-9]\d*$/.test(run) && runId <= 2147483647;
  const blocked = publications.some(entry => entry.resultId === resultId && entry.runId === runId);
  const busy = loading || publish.isPending;
  const ready = !!selected && validRun && !busy && !blocked && !publish.isSuccess;

  return <div className="grid min-w-0 gap-3">
    {review && selected && !blocked ? <div className="grid gap-3 rounded-xl border border-cyan-300/20 bg-cyan-300/5 p-4">
      <h3 className="text-sm font-semibold text-white">Publish {reference} to Qase run #{review.runId}?</h3>
      <p className="text-sm text-slate-200">{describe(selected)}</p>
      <p className={hint}>Qase will receive the result status. Notes stay in TestImprint.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!ready} onClick={() => publish.mutate(review)}>
          {publish.isPending ? "Publishing…" : "Publish to Qase"}
        </button>
        <button type="button" className={secondary} disabled={publish.isPending} onClick={() => setReview(null)}>Cancel</button>
      </div>
    </div> : <form className="grid min-w-0 items-end gap-3 md:grid-cols-[minmax(0,1fr)_9rem_auto]" onSubmit={event => {
      event.preventDefault();
      if (ready) {
        publish.reset();
        setReview({ resultId, runId });
      }
    }}>
      <label className="grid min-w-0 gap-1.5 text-sm text-slate-300">Result to publish
        <select className={field} disabled={busy} value={resultId} onChange={event => { setResultId(event.target.value); publish.reset(); }}>
          {results.map(result => <option key={result.id} value={result.id}>{describe(result)}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1.5 text-sm text-slate-300">Qase run ID
        <input type="text" className={field} disabled={busy} inputMode="numeric" required pattern="[1-9][0-9]*"
          placeholder="Run number" value={run} aria-invalid={!!run && !validRun}
          onChange={event => { setRun(event.target.value.trim()); publish.reset(); }} />
      </label>
      <button type="submit" className={secondary} disabled={!ready}>Review publication</button>
    </form>}
    {run && !validRun && <p role="alert" className="text-sm text-rose-300">Enter a whole run ID from 1 to 2147483647.</p>}
    {publish.isError && <p role="alert" className="text-sm text-rose-300">{publish.error.message}</p>}
    {publish.isSuccess && <p role="status" className="text-sm text-emerald-300">
      {publish.data.duplicate ? "Already published. No duplicate was sent." : "Result published to Qase."}
    </p>}
    {!review && !publish.isSuccess && <p className={hint}>
      {blocked ? "This result already has a delivery record for that run. Check the history below." : "Choose an existing run in project " + code + ". You’ll review the result before publishing."}
    </p>}
  </div>;
}
