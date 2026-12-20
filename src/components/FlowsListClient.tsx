import { useDraftProject, ProjectSelect } from "@/components/Projects";
import { lazy, Suspense, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { aiProviders, type AIStatus } from "@/lib/ai-settings";
import { fetchJson } from "@/lib/fetch-json";
import { environmentsQueryOptions, flowGenerationQueryOptions } from "@/lib/api";
import type { FlowLibraryItem } from "@/lib/types";
import { LaunchModal } from "./run-launch/LaunchModal";
import Icon from "./navbar/Icon";
import FlowDrawer from "./flow-library/FlowDrawer";
import FlowLibrary from "./flow-library/FlowLibrary";
import type { Pane } from "./flow-library/FlowRow";
import "./run-history/run-history.css";
import "./flow-library/flow-library.css";

// Keep request editors and device/provider setup out of the browsing path.
const ApiFlowCreateDialog = lazy(() => import("./ApiFlowCreateDialog"));
const HostedBrowserTest = lazy(() => import("./HostedBrowserTest"));
const LibraryRunDialog = lazy(async () => ({
  default: (await import("./flow-detail/RunFlowDialog")).LibraryRunDialog,
}));

type Props = {
  flows: FlowLibraryItem[];
  workspaceId?: string;
};
type Creation = "choose" | "generate" | "api" | "browser";

function CreateTest({ hosted, onChoose }: { hosted?: boolean; onChoose: (choice: Creation) => void }) {
  return (
    <div className="fl-create">
      {!hosted && <button className="rh-control" onClick={() => onChoose("generate")}><Icon name="ai" /> Generate with AI</button>}
      <button className="rh-control" onClick={() => onChoose("api")}><Icon name="api" /> New API test</button>
      {hosted
        ? <button className="rh-control fl-primary" aria-haspopup="dialog" onClick={() => onChoose("browser")}><Icon name="browser" /> New browser test</button>
        : <Link className="rh-control fl-primary" to="/dashboard/cloud-recorder"><Icon name="record" /> Record test</Link>}
    </div>
  );
}

export default function FlowsListClient({ flows, workspaceId }: Props) {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "flows:write");
  const canRun = can(user?.activeWorkspace, "runs:execute");
  const [creation, setCreation] = useState<Creation>();
  const [preview, setPreview] = useState<{ id: string; pane: Pane }>();
  const [runId, setRunId] = useState<string>();
  const selected = preview && flows.find((flow) => flow.id === preview.id);

  return (
    <>
      <div className="test-library">
        <header className="rh-line">
          <h1 className="font-display">Tests</h1>
          {editable && <>
            <CreateTest hosted={user?.hosted} onChoose={setCreation} />
            <button className="rh-control fl-primary fl-new" aria-haspopup="dialog" onClick={() => setCreation("choose")}>
              <Icon name="plus" /> New test <Icon name="down" />
            </button>
          </>}
        </header>
        {editable && creation === "choose" && (
          <LaunchModal labelledBy="fl-create-title" onClose={() => setCreation(undefined)}>
            <div className="rh-line mb-4">
              <h2 className="font-display font-bold text-xl" id="fl-create-title">New test</h2>
              <button className="rh-control" aria-label="Close" onClick={() => setCreation(undefined)}><Icon name="close" /></button>
            </div>
            <CreateTest hosted={user?.hosted} onChoose={setCreation} />
          </LaunchModal>
        )}
        <FlowLibrary flows={flows} onInspect={(id, pane) => setPreview({ id, pane })} onRun={canRun ? setRunId : undefined} />
        {selected && preview && (
          <FlowDrawer
            key={selected.id}
            flow={selected}
            initialPane={preview.pane}
            workspaceId={workspaceId}
            onClose={() => setPreview(undefined)}
            onRun={canRun ? () => setRunId(selected.id) : undefined}
          />
        )}
      </div>
      <Suspense fallback={<p className="sr-only" role="status">Loading test controls…</p>}>
        {canRun && runId && <LibraryRunDialog flowId={runId} onClose={() => setRunId(undefined)} />}
        {editable && creation === "api" && <ApiFlowCreateDialog workspaceId={workspaceId} onClose={() => setCreation(undefined)} />}
        {editable && user?.hosted && creation === "browser" && (
          <HostedBrowserTest
            workspaceId={workspaceId ?? user.activeWorkspace?.id}
            onClose={() => setCreation(undefined)}
            onSaved={id => {
              setCreation(undefined);
              if (canRun) setRunId(id);
            }}
          />
        )}
      </Suspense>
      {editable && !user?.hosted && creation === "generate" && <GenerateModal onClose={() => setCreation(undefined)} />}
    </>
  );
}

/* ── Generate-with-AI modal ──────────────────────────────────────────────── */

function GenerateModal({ onClose }: { onClose: () => void }) {
  const { user } = useAuth();
  const { data: ai } = useQuery({
    queryKey: ["ai-status", user?.activeWorkspace?.id],
    queryFn: () => fetchJson<AIStatus>("/api/ai/status", { cache: "no-store" }),
    staleTime: 0,
  });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: environments = [] } = useQuery(environmentsQueryOptions());

  const [prompt, setPrompt] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [environmentId, setEnvironmentId] = useState<string>("");
  const [useSmartModel, setUseSmartModel] = useState(false);
  const [generationId, setGenerationId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const start = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/flows/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: prompt.trim(),
          targetUrl: targetUrl.trim(),
          environmentId: environmentId || undefined,
          model: ai?.configurableModel && useSmartModel ? "claude-sonnet-4-5" : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to start generation");
      return json as { id: string };
    },
    onSuccess: (data) => {
      setGenerationId(data.id);
      setSubmitError(null);
    },
    onError: (err: Error) => setSubmitError(err.message),
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Generate flow with AI"
      onKeyDown={(event) => { if (event.key === "Escape" && !generationId && !start.isPending) onClose(); }}
      onClick={() => generationId ? null : onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl border border-white/10 bg-obsidian shadow-[0_24px_80px_rgba(0,0,0,0.6)] max-h-[90vh] flex flex-col overflow-hidden"
      >
        {!generationId ? (
          <div className="flex flex-col flex-1 min-h-0 p-6 overflow-y-auto">
            <h3 className="font-display text-xl font-bold text-white mb-1">Generate flow with AI</h3>
            <p className="text-xs text-slate-400 mb-5">
              Describe the user journey you want tested. The selected model drives a real browser to
              perform the goal and captures the steps as a reusable flow you can review and save.
            </p>

            <div className="space-y-4">
              <div>
                <label htmlFor="gen-prompt" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                  Goal
                </label>
                <textarea
                  id="gen-prompt"
                  autoFocus
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="e.g. Sign in as a returning customer and reach the order history page."
                  maxLength={1000}
                  className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/50"
                />
              </div>

              <div>
                <label htmlFor="gen-url" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                  Starting URL
                </label>
                <input
                  id="gen-url"
                  type="url"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://staging.example.com"
                  className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/50"
                />
              </div>

              <div>
                <label htmlFor="gen-env" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                  Environment (for credentials and variable expansion)
                </label>
                <select
                  id="gen-env"
                  value={environmentId}
                  onChange={(e) => setEnvironmentId(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
                >
                  <option value="" className="bg-slate-900">No environment (no credentials)</option>
                  {environments.map((e) => (
                    <option key={e.id} value={e.id} className="bg-slate-900">
                      {e.label} ({e.name})
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-[11px] text-slate-500">
                  Tip: reference variables in the goal as <code className="text-slate-300">{"{{TEST_USER_EMAIL}}"}</code>. The agent uses them to log in.
                </p>
              </div>

              {ai?.configurableModel ? <label className="flex items-start gap-3 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2.5 cursor-pointer hover:bg-white/[0.04]">
                <input
                  type="checkbox"
                  checked={useSmartModel}
                  onChange={(e) => setUseSmartModel(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-white/20 bg-white/5 text-cyan-500 focus:ring-cyan-500/40"
                />
                <span className="flex-1 text-xs">
                  <span className="block font-medium text-white">Use higher-quality model</span>
                  <span className="block text-slate-500 mt-0.5">
                    {useSmartModel
                      ? "Use Claude Sonnet 4.5 for this generation."
                      : "Use Claude Haiku 4.5 for this generation."}
                  </span>
                </span>
              </label> : <p className="break-words text-sm text-slate-300">
                {ai?.provider ? aiProviders[ai.provider].name + " · " + ai.model :
                  ai ? "AI is unavailable. Check Settings → AI providers." : "Checking the workspace AI provider…"}
              </p>}

              {submitError && <p className="text-xs text-rose-400">{submitError}</p>}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => start.mutate()}
                  disabled={!ai?.provider || !prompt.trim() || !targetUrl.trim() || start.isPending}
                  className="flex-1 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-500 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                >
                  {start.isPending ? "Starting…" : "Generate flow"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <GenerationProgress
            generationId={generationId}
            onCancel={onClose}
            onAccepted={(flowId) => {
              queryClient.invalidateQueries({ queryKey: ["flows"] });
              navigate({ to: "/dashboard/flows/$id", params: { id: flowId } });
            }}
          />
        )}
      </div>
    </div>
  );
}

function modelLabel(model: string): string {
  if (model === "claude-haiku-4-5") return "Haiku 4.5";
  if (model === "claude-sonnet-4-5") return "Sonnet 4.5";
  return model;
}

function GenerationProgress({
  generationId,
  onCancel,
  onAccepted,
}: {
  generationId: string;
  onCancel: () => void;
  onAccepted: (flowId: string) => void;
}) {
  const [target, setTarget] = useDraftProject();
  const { data: gen } = useQuery(flowGenerationQueryOptions(generationId));
  const [name, setName] = useState("");

  const accept = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/flows/generations/${generationId}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || undefined, projectId: target }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save flow");
      return json as { flowId: string };
    },
    onSuccess: (data) => onAccepted(data.flowId),
  });

  const cancel = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/flows/generations/${generationId}/cancel`, {
        method: "POST",
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? "Failed to cancel");
      }
    },
  });

  if (!gen) return <p className="text-sm text-slate-400">Loading…</p>;

  const isRunning = gen.status === "pending" || gen.status === "running";
  const isSuccess = gen.status === "succeeded";
  const isFailed = gen.status === "failed";
  const isCancelled = gen.status === "cancelled";

  const showSaveFooter = isSuccess || (isCancelled && gen.steps.length > 0);

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Header (non-scrolling so the title stays visible) */}
      <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-4 border-b border-white/[0.06]">
        <div>
          <h3 className="font-display text-lg font-bold text-white">
            {isRunning
              ? "Generating flow…"
              : isSuccess
                ? "Review captured flow"
                : isCancelled
                  ? "Generation cancelled"
                  : "Generation failed"}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            {gen.steps.length} {gen.steps.length === 1 ? "step" : "steps"} · {gen.costUsd > 0 && ("$" + gen.costUsd.toFixed(4) + " · ")}{gen.tokensIn + gen.tokensOut} tokens · {modelLabel(gen.model)}
            {gen.cacheReadTokens > 0 && (
              <>
                {" · "}
                <span className="text-cyan-400">
                  {Math.round(
                    (gen.cacheReadTokens / Math.max(1, gen.tokensIn)) * 100,
                  )}
                  % cached
                </span>
              </>
            )}
          </p>
        </div>
        {isRunning ? (
          <button
            type="button"
            onClick={() => cancel.mutate()}
            disabled={cancel.isPending}
            className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
          >
            {cancel.isPending ? "Cancelling…" : "Stop"}
          </button>
        ) : (
          <button
            type="button"
            onClick={onCancel}
            className="text-xs text-slate-400 hover:text-white"
          >
            Close
          </button>
        )}
      </div>

      {/* Scrollable body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
        {isRunning && (
          <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 flex items-center gap-3">
            <span className="inline-block h-2 w-2 rounded-full bg-cyan-400 animate-pulse" />
            <span className="text-xs text-cyan-200">
              The agent is driving a browser. Live updates every 2 seconds.
            </span>
          </div>
        )}

        {isFailed && gen.error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">
            <p className="text-xs text-rose-200 font-mono break-all">{gen.error}</p>
          </div>
        )}

        {isCancelled && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
            <p className="text-xs text-amber-200">
              You stopped this generation. {gen.steps.length > 0 ? "Partially captured steps are preserved below — you can save them as a starting point or discard." : "No steps were captured."}
            </p>
          </div>
        )}

        {/* Trace / steps panel */}
        <div className="rounded-lg border border-white/10 bg-white/[0.02]">
          <div className="px-4 py-2 border-b border-white/[0.06] text-[10px] font-semibold uppercase tracking-widest text-slate-500">
            Agent trace
          </div>
          <div className="max-h-64 overflow-y-auto divide-y divide-white/[0.05]">
            {gen.trace.length === 0 ? (
              <p className="px-4 py-6 text-xs text-slate-500 text-center">Waiting for first action…</p>
            ) : (
              gen.trace.map((t) => (
                <div key={t.iteration} className="px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-mono text-slate-500">#{t.iteration}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${t.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300"}`}>
                      {t.tool}
                    </span>
                  </div>
                  {t.thought && <p className="text-slate-300 mb-1">{t.thought}</p>}
                  {!t.ok && t.error && <p className="text-rose-300 font-mono break-all">{t.error}</p>}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Final screenshot — capped height so it doesn't dominate the modal */}
        {gen.finalScreenshot && (
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
              Final state
            </p>
            <div className="rounded-lg border border-white/10 overflow-hidden bg-black/30 max-h-48 flex items-center justify-center">
              <img
                src={gen.finalScreenshot}
                alt="Final state"
                className="max-h-48 w-auto object-contain"
              />
            </div>
          </div>
        )}
      </div>

      {/* Sticky footer — always visible regardless of body scroll position */}
      {showSaveFooter && (
        <div className="border-t border-white/[0.06] bg-obsidian/80 backdrop-blur px-6 py-4 space-y-3">
          <div>
            <ProjectSelect value={target} onChange={setTarget} />
            <label htmlFor="gen-flow-name" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
              Save as flow named
            </label>
            <input
              id="gen-flow-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={gen.prompt.slice(0, 80)}
              maxLength={200}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="flex-1 rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={() => accept.mutate()}
              disabled={accept.isPending || gen.steps.length === 0}
              className="flex-1 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
            >
              {accept.isPending ? "Saving…" : "Save as flow"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
