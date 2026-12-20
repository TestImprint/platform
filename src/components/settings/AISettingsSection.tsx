import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { aiProviderIds, aiProviders, type AIProvider, type AISettings } from "@/lib/ai-settings";
import type { ActiveWorkspace } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { fetchJson } from "@/lib/fetch-json";

const url = "/api/ai/settings";
const field = "mt-1.5 block w-full min-w-0 rounded-lg border border-white/15 bg-slate-950/50 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-300";
const secondary = "rounded-lg border border-white/15 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50";
const keyFor = (id: string) => ["ai-settings", id];
type Operation = "test" | "save" | "remove" | "server" | "disabled";

export default function AISettingsSection({ workspace }: { workspace: ActiveWorkspace }) {
  const manage = can(workspace, "integrations:manage");
  const query = useQuery({
    queryKey: keyFor(workspace.id), enabled: manage,
    queryFn: () => fetchJson<AISettings>(url, { cache: "no-store" }), retry: false,
  });
  if (!manage) return <p className="rounded-xl border border-white/10 p-5 text-sm text-slate-300">Ask a teammate with Manage integrations permission to configure AI providers.</p>;
  if (query.isPending) return <p role="status" className="text-sm text-slate-300">Loading AI providers…</p>;
  if (query.isError || query.data.workspaceId !== workspace.id) return (
    <div role="alert" className="text-sm text-rose-200">Could not load workspace AI settings. <button type="button" className="underline" onClick={() => void query.refetch()}>Try again</button></div>
  );
  return <ProviderEditor workspace={workspace} settings={query.data} />;
}

function ProviderEditor({ workspace, settings }: { workspace: ActiveWorkspace; settings: AISettings }) {
  const client = useQueryClient();
  const active = settings.source === "workspace" ? settings.provider : null;
  const [provider, setProvider] = useState<AIProvider>(active ?? settings.provider ?? "anthropic");
  const saved = settings.saved.find(row => row.provider === provider);
  const [model, setModel] = useState<string>(saved?.model ?? aiProviders[provider].model);
  const [automatic, setAutomatic] = useState(saved?.automatic ?? false);
  const key = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<Operation>();
  const [confirm, setConfirm] = useState<Operation>();
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const name = aiProviders[provider].name;
  const current = settings.provider
    ? aiProviders[settings.provider].name + " · " + settings.model + (settings.source === "server" ? " (server default)" : "")
    : settings.source === "disabled" ? "AI is off" : "No server key configured";
  function clearFeedback() {
    setConfirm(undefined);
    setNotice(undefined);
  }
  function choose(next: AIProvider) {
    if (next === provider) return;
    const connection = settings.saved.find(row => row.provider === next);
    if (key.current) key.current.value = "";
    clearFeedback();
    setProvider(next);
    setModel(connection?.model ?? aiProviders[next].model);
    setAutomatic(connection?.automatic ?? false);
  }
  async function perform(action: Operation) {
    if (busy) return;
    const apiKey = key.current?.value.trim();
    clearFeedback();
    if ((action === "test" || action === "save") && (!model.trim() || (!apiKey && !saved && provider !== "ollama"))) {
      setNotice({ error: true, message: "Enter a model ID and an API key." });
      return;
    }
    const workspaceId = workspace.id;
    const body = action === "remove" ? { workspaceId, provider } :
      action === "server" || action === "disabled" ? { workspaceId, provider: action } :
      { workspaceId, provider, model: model.trim(), automatic, apiKey: apiKey || undefined };
    setBusy(action);
    try {
      if (action === "test") {
        await fetchJson(url + "/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        setNotice({ message: name + " responded successfully. Testing leaves your saved settings unchanged." });
        return;
      }
      const result = await fetchJson<AISettings>(url, {
        method: action === "remove" ? "DELETE" : "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (key.current) key.current.value = "";
      client.setQueryData(keyFor(workspaceId), result);
      void client.invalidateQueries({ queryKey: ["ai-status", workspaceId] });
      const connection = result.saved.find(row => row.provider === provider);
      setAutomatic(connection?.automatic ?? false);
      setModel(connection?.model ?? aiProviders[provider].model);
      const message = action === "save" ? name + " is active for this workspace." :
        action === "remove" ? name + " key removed." :
        action === "server" ? "Using the server defaults." : "AI is off for this workspace.";
      setNotice({ message });
    } catch (error) {
      setNotice({ error: true, message: error instanceof Error ? error.message : "Unable to update AI settings." });
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 p-4 sm:p-6">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold text-white">AI providers</h2>
          <p className="mt-1 break-words text-sm text-slate-400">Choose which model the team uses in {workspace.name}.</p>
        </div>
        <div className="min-w-0 max-w-full text-xs text-slate-400">
          Current connection
          <p className="mt-1 flex items-center gap-2 break-all text-sm font-medium text-slate-100">
            <span className={"h-2 w-2 shrink-0 rounded-full " + (settings.provider ? "bg-emerald-400" : "bg-slate-500")} />
            {current}
          </p>
        </div>
      </header>
      {!settings.localAvailable && <p className="px-4 pt-4 text-xs text-slate-400 sm:px-6">For Ollama or a compatible local model, ask the operator to set OLLAMA_BASE_URL.</p>}
      <fieldset disabled={!!busy} className="min-w-0 space-y-5 p-4 sm:p-6">
        <div role="group" aria-label="Choose AI provider" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {aiProviderIds.filter(id => id !== "ollama" || settings.localAvailable || settings.saved.some(row => row.provider === id)).map(id => (
            <button key={id} type="button" aria-pressed={provider === id} onClick={() => choose(id)}
              className={"rounded-xl border px-3 py-3 text-left transition-colors " + (provider === id
                ? "border-cyan-400/70 bg-cyan-400/[0.08] text-cyan-200"
                : "border-white/10 text-slate-200 hover:bg-white/[0.04]")}>
              <span className="flex items-center justify-between gap-1 text-sm font-semibold">
                {aiProviders[id].name}
                <span className={"h-3 w-3 shrink-0 rounded-full " + (provider === id ? "border-[3px] border-cyan-300" : "border border-slate-500")} />
              </span>
              <span className="mt-1 block text-xs text-slate-400">{active === id ? "Active" : id === "ollama" ? "Local endpoint" : settings.saved.some(row => row.provider === id) ? "Key saved" : "No key"}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor="ai-model" className="text-sm font-medium text-slate-200">Model ID</label>
            <input id="ai-model" className={field} autoComplete="off" spellCheck={false} value={model} maxLength={160}
              onChange={event => { setModel(event.target.value); clearFeedback(); }} />
            <p className="mt-1.5 text-xs leading-5 text-slate-400">
              {provider === "openrouter" ? "Include the publisher, for example openai/gpt-4o-mini." : "Use a model with structured output and tool support."}
            </p>
          </div>
          {provider === "ollama" ? <p className="self-center text-sm leading-6 text-slate-300">The operator manages this endpoint and credentials. Choose a locally installed model supporting structured output. Confirm its privacy settings with your operator.</p> : <div className="min-w-0">
            <label htmlFor="ai-provider-key" className="text-sm font-medium text-slate-200">{name} API key</label>
            <input ref={key} id="ai-provider-key" type="password" className={field} autoComplete="new-password" spellCheck={false}
              maxLength={4096} onChange={clearFeedback} placeholder={saved ? "Blank keeps saved key" : "Paste your provider key"} />
            <p className="mt-1.5 text-xs leading-5 text-slate-400">Keys are encrypted on the server. Saved values stay hidden.</p>
          </div>}
        </div>
        <div className="space-y-3 rounded-xl bg-white/[0.035] p-4">
          <p className="text-sm leading-6 text-slate-300">
            When a teammate uses AI, the provider receives relevant test steps, prompts, run details or page content. Usage may incur charges.
          </p>
          <label className="flex items-start gap-2 text-sm font-medium text-slate-200">
            <input className="mt-0.5 h-4 w-4 shrink-0 accent-cyan-400" type="checkbox" checked={automatic}
              onChange={event => { setAutomatic(event.target.checked); clearFeedback(); }} />
            Allow automatic failure analysis and selector healing during runs
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="rounded-lg bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-50"
            onClick={() => void perform("save")}>{busy === "save" ? "Saving…" : "Save and activate"}</button>
          <button type="button" className={secondary} onClick={() => void perform("test")}>{busy === "test" ? "Testing…" : "Test connection"}</button>
          {saved && <button type="button" onClick={() => { clearFeedback(); setConfirm("remove"); }}
            className="text-sm font-medium text-rose-300 sm:ml-auto">{provider === "ollama" ? "Remove connection" : "Remove key"}</button>}
        </div>
        <p className="text-xs leading-5 text-slate-400">Testing sends a short sample request without workspace data. Saving alone sends no test request.</p>
        {notice && <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-sm text-rose-300" : "text-sm text-emerald-300"}>{notice.message}</p>}
        <div className="flex flex-wrap gap-x-5 gap-y-3 border-t border-white/10 pt-4 text-sm text-slate-300">
          {settings.source !== "disabled" && <button type="button" onClick={() => { clearFeedback(); setConfirm("disabled"); }}>Turn off workspace AI</button>}
          {settings.source !== "server" && <button type="button" onClick={() => { clearFeedback(); setConfirm("server"); }}>Use server defaults</button>}
        </div>
        {confirm && <div className="space-y-3 rounded-xl border border-amber-300/20 bg-amber-400/5 p-4 text-sm text-amber-100">
          <p>{confirm === "remove" ? "Remove the saved " + name + " connection from this workspace?" + (active === provider ? " AI will turn off." : "") :
            confirm === "server" ? "Use the operator’s server settings, including any automatic requests they enable? Saved workspace keys will remain available." :
            "Stop future AI requests for this workspace? Saved keys will remain available."}</p>
          <div className="flex gap-3"><button type="button" className={secondary} onClick={() => void perform(confirm)}>Confirm</button>
            <button type="button" onClick={clearFeedback}>Cancel</button></div>
        </div>}
      </fieldset>
    </section>
  );
}
