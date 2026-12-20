import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
const field =
  "w-full rounded-lg border border-white/10 bg-[#101218] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400";
const button = "ex-button ex-primary";
type Rule = {
  id: string;
  suiteId: string;
  name: string;
  pathPattern: string;
  moduleName?: string | null;
  flowIds: string[];
  mandatorySmoke: boolean;
  enabled: boolean;
};
type Selection = {
  mode: "selected" | "full";
  fallbackReason?: string;
  changedFiles: string[];
  reasons: Array<{ flowId: string; name: string; reasons: string[] }>;
  skipped: Array<{ flowId: string; name: string; reason: string }>;
};
export default function ImpactRulesManager({ canManage }: { canManage: boolean }) {
  const client = useQueryClient();
  const [suiteId, setSuiteId] = useState("");
  const [name, setName] = useState("");
  const [pattern, setPattern] = useState("src/checkout/**");
  const [moduleName, setModuleName] = useState("");
  const [flowIds, setFlowIds] = useState<string[]>([]);
  const [smoke, setSmoke] = useState(false);
  const [files, setFiles] = useState("src/checkout/payment.ts");
  const suites = useQuery({
    queryKey: ["impact", "suites"],
    queryFn: () => fetchJson<Array<{ id: string; name: string }>>("/api/suites"),
  });
  const suite = useQuery({
    queryKey: ["impact", "suite", suiteId],
    queryFn: () =>
      fetchJson<{ suiteFlows: Array<{ flowId: string; flow: { name: string } }> }>(`/api/suites/${suiteId}`),
    enabled: !!suiteId,
  });
  const rules = useQuery({
    queryKey: ["impact", "rules", suiteId],
    queryFn: () => fetchJson<{ rules: Rule[] }>(`/api/impact/rules?suiteId=${encodeURIComponent(suiteId)}`),
    enabled: !!suiteId,
  });
  const save = useMutation({
    mutationFn: () =>
      fetchJson("/api/impact/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          suiteId,
          name,
          pathPattern: pattern,
          moduleName: moduleName || null,
          flowIds,
          mandatorySmoke: smoke,
          enabled: true,
        }),
      }),
    onSuccess: async () => {
      setName("");
      await client.invalidateQueries({ queryKey: ["impact", "rules"] });
    },
  });
  const change = useMutation({
    mutationFn: ({ rule, remove }: { rule: Rule; remove?: boolean }) =>
      fetchJson(`/api/impact/rules/${rule.id}`, {
        method: remove ? "DELETE" : "PATCH",
        headers: { "Content-Type": "application/json" },
        ...(remove
          ? {}
          : {
              body: JSON.stringify({
                suiteId: rule.suiteId,
                name: rule.name,
                pathPattern: rule.pathPattern,
                moduleName: rule.moduleName,
                flowIds: rule.flowIds,
                mandatorySmoke: rule.mandatorySmoke,
                enabled: !rule.enabled,
              }),
            }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["impact", "rules"] }),
  });
  const preview = useMutation({
    mutationFn: () =>
      fetchJson<Selection>("/api/impact/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          suiteId,
          files: files
            .split("\n")
            .map((item) => item.trim())
            .filter(Boolean),
          complete: true,
        }),
      }),
  });
  const error = suites.error || suite.error || rules.error || save.error || change.error || preview.error;
  return (
    <section className="space-y-6">
      <div className="max-w-3xl">
        <h2 className="font-display text-xl font-bold text-white">Pull request selection</h2>
        <p className="mt-2 text-sm leading-6 text-slate-400">
          Map repository paths or modules to suite flows. Mandatory smoke flows always run. Missing rules,
          unmapped paths, or incomplete GitHub file lists select the full suite.
        </p>
      </div>
      <label className="block max-w-lg text-xs text-slate-400">
        Suite
        <select
          className={`${field} mt-2`}
          value={suiteId}
          onChange={(event) => {
            setSuiteId(event.target.value);
            setFlowIds([]);
            preview.reset();
          }}
        >
          <option value="">Choose a suite</option>
          {suites.data?.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      {suiteId && (
        <div className="ex-grid">
          <div className="space-y-4">
            {canManage && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  save.mutate();
                }}
                className="space-y-4 ex-box"
              >
                <h3 className="text-sm font-semibold text-white">New impact rule</h3>
                <label className="block text-xs text-slate-400">
                  Rule name
                  <input
                    required
                    className={`${field} mt-2`}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-slate-400">
                    Path glob
                    <input
                      required
                      className={`${field} mt-2 font-mono`}
                      value={pattern}
                      onChange={(event) => setPattern(event.target.value)}
                    />
                  </label>
                  <label className="text-xs text-slate-400">
                    Module label (optional)
                    <input
                      className={`${field} mt-2`}
                      value={moduleName}
                      onChange={(event) => setModuleName(event.target.value)}
                    />
                  </label>
                </div>
                <fieldset>
                  <legend className="mb-2 text-xs text-slate-400">Mapped suite flows</legend>
                  {suite.data?.suiteFlows.map((item) => (
                    <label key={item.flowId} className="mb-2 flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={flowIds.includes(item.flowId)}
                        onChange={() =>
                          setFlowIds((current) =>
                            current.includes(item.flowId)
                              ? current.filter((id) => id !== item.flowId)
                              : [...current, item.flowId],
                          )
                        }
                      />
                      {item.flow.name}
                    </label>
                  ))}
                </fieldset>
                <label className="flex gap-2 text-xs text-amber-200">
                  <input type="checkbox" checked={smoke} onChange={(event) => setSmoke(event.target.checked)} />
                  Always include these as mandatory smoke tests
                </label>
                <button className={button} disabled={save.isPending || !flowIds.length}>
                  Save rule
                </button>
              </form>
            )}
            {rules.data?.rules.map((rule) => (
              <article key={rule.id} className="rounded-xl border border-white/10 px-4 py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-white">
                      {rule.name}
                      {rule.mandatorySmoke && (
                        <span className="ml-2 text-[10px] uppercase tracking-wider text-amber-300">Smoke</span>
                      )}
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-slate-500">
                      {rule.pathPattern} · {rule.flowIds.length} flows · {rule.enabled ? "Enabled" : "Paused"}
                    </p>
                  </div>
                  {canManage && (
                    <>
                      <button
                        type="button"
                        className="text-xs text-cyan-300"
                        onClick={() => change.mutate({ rule })}
                      >
                        {rule.enabled ? "Pause" : "Enable"}
                      </button>
                      <button
                        type="button"
                        className="text-xs text-rose-300"
                        onClick={() => change.mutate({ rule, remove: true })}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
          <div className="ex-box">
            <h3 className="font-display text-lg font-semibold text-white">Selection preview</h3>
            <p className="mt-2 text-xs leading-5 text-slate-400">
              One repository-relative changed path per line. This preview does not dispatch runs.
            </p>
            <textarea
              aria-label="Changed paths"
              rows={6}
              className={`${field} mt-4 font-mono text-xs`}
              value={files}
              onChange={(event) => setFiles(event.target.value)}
            />
            <button
              type="button"
              disabled={preview.isPending}
              className={`${button} mt-3`}
              onClick={() => preview.mutate()}
            >
              Explain selection
            </button>
            {preview.data && (
              <div className="mt-5 space-y-3">
                <p
                  role="status"
                  className={`rounded-lg px-3 py-2 text-xs ${preview.data.mode === "full" ? "bg-amber-400/10 text-amber-200" : "bg-cyan-400/10 text-cyan-200"}`}
                >
                  {preview.data.mode === "full"
                    ? `Full suite: ${preview.data.fallbackReason}`
                    : `${preview.data.reasons.length} flows selected · ${preview.data.skipped.length} skipped`}
                </p>
                {preview.data.reasons.map((item) => (
                  <div key={item.flowId} className="border-l-2 border-cyan-400/40 pl-3">
                    <p className="text-sm text-white">{item.name}</p>
                    {item.reasons.map((reason, index) => (
                      <p key={index} className="mt-1 break-words text-xs leading-5 text-slate-400">
                        {reason}
                      </p>
                    ))}
                  </div>
                ))}
                {preview.data.skipped.map((item) => (
                  <p key={item.flowId} className="text-xs leading-5 text-slate-500">
                    Skipped {item.name}: {item.reason}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-300">
          {error.message}
        </p>
      )}
    </section>
  );
}
