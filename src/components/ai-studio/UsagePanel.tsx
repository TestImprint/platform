import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { aiProviderIds, aiProviders } from "@/lib/ai-settings";
import type { Budget, Usage } from "@/lib/ai-studio";
import { fetchJson } from "@/lib/fetch-json";
import { button, field, message, panel, primary } from "./shared";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const key = (workspaceId: string) => ["ai-usage", workspaceId];

export function UsagePanel({ workspaceId, manage }: { workspaceId: string; manage: boolean }) {
  const query = useQuery({
    queryKey: key(workspaceId), retry: false,
    queryFn: ({ signal }) => fetchJson<Usage>("/api/ai-studio/usage", { cache: "no-store", signal }),
  });
  if (query.isPending) return <p role="status">Loading usage…</p>;
  if (query.isError) return <button type="button" className={button} onClick={() => void query.refetch()}>Unable to load usage. Try again</button>;
  const { period, rows, reserved, reservedDollars, budget } = query.data;
  const tokens = rows.reduce((a, r) => a + r.input + r.output, 0);
  const dollars = rows.reduce((a, r) => a + r.dollars, 0);
  const unpriced = rows.reduce((a, r) => a + r.unpriced, 0);
  return <div className="space-y-5">
    <section className={panel}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-white">Workspace usage · {period} UTC</h3>
        <button type="button" className={button} disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh</button>
      </header>
      <div className="grid gap-4 sm:grid-cols-2">
        <Metric label="Tokens" value={tokens} limit={budget.tokenLimit} reserved={reserved} />
        <Metric label="Estimated spend" value={dollars} limit={budget.dollarLimit} reserved={reservedDollars} money />
      </div>
      {unpriced > 0 && <p className="text-amber-200">{unpriced} requests had no rates and are excluded from spend.</p>}
      {rows.length ? <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
          <thead className="text-slate-400"><tr>{["Provider / model", "Calls", "Failed", "Input", "Output", "Estimated calls", "Unpriced", "Cost"].map((v, i) =>
            <th className={"px-2 py-2 font-medium " + (i ? "" : "text-left")} key={v}>{v}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr className="border-t border-white/10" key={row.provider + ":" + row.model}>
            <td className="px-2 py-3 text-left">{aiProviders[row.provider].name} · {row.model}</td>
            {[row.requests, row.failures, row.input, row.output, row.estimated, row.unpriced].map((v, i) =>
              <td className="px-2 py-3" key={i}>{v.toLocaleString()}</td>)}
            <td className="px-2 py-3">{usd.format(row.dollars)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p>No metered requests this month.</p>}
      <p className="text-xs leading-relaxed text-slate-400">Counts include workspace AI requests through the shared provider. Connection tests are excluded. When usage is unavailable, tokens are estimated from text length. Compare costs with your provider invoice.</p>
    </section>
    {manage ? <BudgetForm workspaceId={workspaceId} usage={query.data} key={query.data.version} />
      : <p>Ask a teammate with Manage integrations permission to change limits and rates.</p>}
  </div>;
}

function Metric({ label, value, limit, reserved, money }: {
  label: string; value: number; limit: number; reserved: number; money?: boolean;
}) {
  const format = (n: number) => money ? usd.format(n) : n.toLocaleString();
  return <div className="space-y-1 rounded-lg border border-white/10 p-3">
    <p className="text-xs text-slate-400">{label}</p>
    <p className="text-lg font-semibold tabular-nums text-white">{format(value)} <span className="text-sm font-normal text-slate-400">/ {limit ? format(limit) : "No limit"}</span></p>
    {limit > 0 && <progress className="h-1 w-full accent-cyan-300" aria-label={label} value={Math.min(limit, value + reserved)} max={limit} />}
    {reserved > 0 && <p className="text-xs text-slate-400">{format(reserved)} reserved</p>}
  </div>;
}

function BudgetForm({ workspaceId, usage }: { workspaceId: string; usage: Usage }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const budget: Budget = { tokenLimit: Number(data.get("tokens")), dollarLimit: Number(data.get("dollars")), rates: {} };
    for (const provider of aiProviderIds) {
      const input = data.get(provider + "-input");
      const output = data.get(provider + "-output");
      if (!input && !output) continue;
      if (!input || !output) return setNotice("Enter both rates for " + aiProviders[provider].name + " or leave both blank.");
      budget.rates[provider] = { input: Number(input), output: Number(output) };
    }
    setBusy(true);
    setNotice("");
    try {
      const next = await fetchJson<Usage>("/api/ai-studio/budget", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, budget, version: usage.version }),
      });
      client.setQueryData(key(workspaceId), next);
    } catch (error) { setNotice(message(error)); } finally { setBusy(false); }
  }
  return <form className={panel} onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}>
    <h3 className="font-semibold text-white">Monthly limits</h3>
    <p className="text-slate-400">Use 0 for no limit. Requests reserve estimated input and the full output allowance. Actual usage can exceed estimates.</p>
    <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
      <label>Tokens<input className={field} type="number" min="0" max="1000000000" required name="tokens" defaultValue={usage.budget.tokenLimit} /></label>
      <label>Budget in USD<input className={field} type="number" min="0" max="1000000" step="any" required name="dollars" defaultValue={usage.budget.dollarLimit} /></label>
    </fieldset>
    <h4 className="font-semibold text-white">Rates per million tokens · USD</h4>
    <p className="text-xs leading-relaxed text-slate-400">Rates apply to future requests across all models of each provider. A dollar limit blocks providers without both rates. Use 0 for free local inference.</p>
    <fieldset disabled={busy} className="grid grid-cols-[1.3fr_1fr_1fr] items-center gap-2">
      <span>Provider</span><span>Input</span><span>Output</span>
      {aiProviderIds.map(provider => <div key={provider} className="contents">
        <span>{aiProviders[provider].name}</span>
        {(["input", "output"] as const).map(direction =>
          <input type="number" key={direction} className={field} aria-label={aiProviders[provider].name + " " + direction + " rate"}
            min="0" max="1000000" step="any" placeholder="—" name={provider + "-" + direction}
            defaultValue={usage.budget.rates[provider]?.[direction] ?? ""} />)}
      </div>)}
    </fieldset>
    <div className="flex flex-wrap items-center gap-3">
      <button className={primary} disabled={busy} type="submit">{busy ? "Saving…" : "Save limits & rates"}</button>
      <span role="status" className={notice ? "text-rose-300" : "text-slate-400"}>{notice || (usage.version ? "Saved · revision " + usage.version : "")}</span>
    </div>
  </form>;
}
