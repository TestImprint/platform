import { can } from "@/lib/permissions";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import { renderSnapshotDocument, type ExecutionEvent, type SnapshotDelta, type SnapshotNode, type StepSnapshot } from "@/lib/snapshots";

type Capture = { id: string; stepIndex: number; stepId: string; phase: "before" | "after"; elapsedMs: number; kind: "dom" | "native"; nodeCount: number; capturedAt: string; truncated: boolean; byteSize: number };
type Artifact = { id: string; category: string; mimeType: string; byteSize: number; downloadUrl: string; startElapsedMs?: number; endElapsedMs?: number };
type Inspector = { provenance: { attempt: number; revision?: number; definitionHash?: string; browser: string; deviceProfileKey: string; environment: string; appBuildId?: string | null }; snapshots: Capture[]; events: ExecutionEvent[]; artifacts: Artifact[]; warnings: string[] };
type Comparison = { available: boolean; mode: string; reason?: string; baselineRunId?: string; baselineCapturedAt?: string; delta?: SnapshotDelta };
type Step = { stepIndex: number; stepId?: string; action: string; status: string; selector?: string; duration?: number | null };
const EMPTY_CAPTURES: Capture[] = [];
const button = "rounded-lg border border-[#454a53] bg-[#292d34] px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-cyan-400/60 hover:bg-[#343a43] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-40";
const field = "min-w-0 rounded-lg border border-[#454a53] bg-[#20242b] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400";
const elapsed = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

export function SnapshotViewport({ snapshot, runId, selected, onSelect, scrollPosition, onViewportScroll }: { snapshot: StepSnapshot; runId: string; selected?: string; onSelect: (id: string) => void; scrollPosition?: { x: number; y: number }; onViewportScroll?: (position: { x: number; y: number }) => void }) {
  const viewportId = useId();
  const container = useRef<HTMLDivElement>(null);
  const expandedPanel = useRef<HTMLDivElement>(null);
  const expandToggle = useRef<HTMLButtonElement>(null);
  const placeholderHeight = useRef(0);
  const [width, setWidth] = useState(480);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const element = container.current; if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, entry.contentRect.width)));
    observer.observe(element); return () => observer.disconnect();
  }, [expanded]);
  useEffect(() => {
    if (!container.current || !scrollPosition) return;
    const element = container.current;
    const x = scrollPosition.x * Math.max(0, element.scrollWidth - element.clientWidth);
    const y = scrollPosition.y * Math.max(0, element.scrollHeight - element.clientHeight);
    if (Math.abs(element.scrollLeft - x) > 1) element.scrollLeft = x;
    if (Math.abs(element.scrollTop - y) > 1) element.scrollTop = y;
  }, [scrollPosition, expanded]);
  useEffect(() => {
    if (!expanded) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    expandedPanel.current?.focus();
    const restoreFocus = () => {
      // Closing the portal remounts the inline trigger, so use its current node.
      const trigger = expandToggle.current;
      if (trigger) trigger.focus({ preventScroll: true });
      else if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setExpanded(false); return; }
      if (event.key !== "Tab") return;
      const controls = expandedPanel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled),[href],[tabindex="0"]');
      const first = controls?.[0], last = controls?.[controls.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === expandedPanel.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener("keydown", onKeyDown); restoreFocus(); };
  }, [expanded]);
  const scale = zoom === "fit" ? Math.min(1, width / snapshot.viewport.width) : zoom / 100;
  const html = useMemo(() => snapshot.kind === "dom" ? renderSnapshotDocument(snapshot, selected) : "", [snapshot, selected]);
  const highlighted = snapshot.nodes.find((node) => node.id === selected);
  const pick = (event: React.MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / scale, y = (event.clientY - box.top) / scale;
    const candidates = snapshot.nodes.filter((node) => node.rect.width > 0 && node.rect.height > 0 && x >= node.rect.x && y >= node.rect.y && x <= node.rect.x + node.rect.width && y <= node.rect.y + node.rect.height && node.style.display !== "none" && node.style.visibility !== "hidden");
    candidates.sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height);
    if (candidates[0]) onSelect(candidates[0].id);
  };
  const viewport = <div className="min-w-0 overflow-hidden rounded-xl border border-[#454a53] bg-[#e7e9ec]">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#454a53] bg-[#282d34] px-3 py-2.5">
      <div className="flex items-center gap-3"><select aria-label="Snapshot zoom" value={zoom} onChange={(event) => setZoom(event.target.value === "fit" ? "fit" : Number(event.target.value))} className={field}><option value="fit">Fit width</option>{[50, 75, 100, 125, 150, 200].map((percent) => <option key={percent} value={percent}>{percent}%</option>)}</select><span aria-live="polite" className="font-mono text-xs text-slate-300">{Math.round(scale * 100)}%</span><button type="button" onClick={() => setZoom(100)} className="hidden text-xs text-slate-200 hover:text-cyan-200 sm:block">Actual size</button></div>
      <button ref={expandToggle} type="button" onClick={() => { if (!expanded) placeholderHeight.current = container.current?.parentElement?.getBoundingClientRect().height || 0; setExpanded((value) => !value); }} className={`${button} flex items-center gap-2`} aria-expanded={expanded}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">{expanded ? <path d="M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6" /> : <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />}</svg>{expanded ? "Exit expanded preview" : "Expand preview"}</button>
    </div>
    <div ref={container} role="region" aria-label="Snapshot canvas" tabIndex={0} onScroll={onViewportScroll ? (event) => { const element = event.currentTarget; onViewportScroll({ x: element.scrollLeft / Math.max(1, element.scrollWidth - element.clientWidth), y: element.scrollTop / Math.max(1, element.scrollHeight - element.clientHeight) }); } : undefined} className="overflow-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-500" style={{ maxHeight: expanded ? "calc(100dvh - 180px)" : "clamp(360px, 62vh, 900px)" }}><div className="relative" style={{ width: snapshot.viewport.width * scale, height: snapshot.viewport.height * scale }}>
      {snapshot.kind === "dom" ? <iframe title="Captured DOM preview" sandbox="" referrerPolicy="no-referrer" srcDoc={html} tabIndex={-1} className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white" style={{ width: snapshot.viewport.width, height: snapshot.viewport.height, transform: `scale(${scale})` }} /> : <img alt="Native step screenshot" src={`/api/runs/${runId}/steps/${snapshot.stepIndex}/image`} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />}
      <button type="button" aria-label="Inspect captured element" onClick={pick} className="absolute inset-0 cursor-crosshair bg-transparent" />
      {highlighted && highlighted.rect.width > 0 && <div aria-hidden="true" className="pointer-events-none absolute border-2 border-cyan-500 bg-cyan-400/10" style={{ left: highlighted.rect.x * scale, top: highlighted.rect.y * scale, width: highlighted.rect.width * scale, height: highlighted.rect.height * scale }} />}
    </div></div>
    <p className="border-t border-[#454a53] bg-[#282d34] px-3 py-2.5 text-[11px] leading-5 text-slate-300">{snapshot.kind === "dom" ? "Frozen DOM · scripts and network disabled" : "Native hierarchy · after-step screenshot"} · {snapshot.viewport.width} × {snapshot.viewport.height} · click to inspect{zoom !== "fit" ? " · scroll to pan" : ""}</p>
  </div>;
  return <>{expanded ? <div aria-hidden="true" style={{ height: placeholderHeight.current }} /> : viewport}{expanded && createPortal(<div className="fixed inset-0 z-[100] overflow-auto bg-[#171b21] p-3 sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) setExpanded(false); }}><div ref={expandedPanel} role="dialog" aria-modal="true" aria-labelledby={`${viewportId}-title`} tabIndex={-1} className="mx-auto w-full max-w-[2400px] outline-none"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 id={`${viewportId}-title`} className="font-display text-lg font-semibold text-white">Snapshot preview · step {snapshot.stepIndex + 1} · {snapshot.phase}</h3><span className="text-xs text-slate-300">Esc to return to the inspector</span></div>{viewport}</div></div>, document.body)}</>;
}

function EventTimeline({ events, stepIndex, onSeek }: { events: ExecutionEvent[]; stepIndex?: number; onSeek?: (elapsedMs: number) => void }) {
  const [kind, setKind] = useState("all"), [stepOnly, setStepOnly] = useState(false);
  const filtered = events.filter((event) => (!stepOnly || stepIndex === undefined || event.stepIndex === stepIndex) && (kind === "all" || kind === "errors" ? kind !== "errors" || event.level === "error" : event.kind === kind));
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-3"><select aria-label="Timeline event filter" value={kind} onChange={(event) => setKind(event.target.value)} className={field}><option value="all">All events</option><option value="errors">Errors only</option><option value="request">Network requests</option><option value="console">Console output</option><option value="step">Test steps</option><option value="quality">Quality checks</option><option value="device">Device events</option><option value="api">API steps</option><option value="capture">Capture notes</option></select><label className="flex items-center gap-2 text-xs text-slate-400"><input type="checkbox" checked={stepOnly} onChange={(event) => setStepOnly(event.target.checked)} />Selected step only</label><span className="ml-auto font-mono text-[10px] text-slate-500">{filtered.length} events</span></div>
    {!filtered.length ? <p className="rounded-lg border border-dashed border-white/10 p-5 text-xs text-slate-500">No matching execution events were captured. Earlier runs may predate the inspector.</p> : <ol aria-label="Execution timeline" className="max-h-[540px] divide-y divide-white/5 overflow-auto rounded-xl border border-white/10">{filtered.slice(0, 1000).map((event) => <li key={event.id} className="grid grid-cols-[58px_minmax(0,1fr)] gap-3 px-3 py-3">{onSeek ? <button type="button" aria-label={`Seek session video to ${elapsed(event.elapsedMs)}`} onClick={() => onSeek(event.elapsedMs)} className="self-start pt-0.5 text-left font-mono text-[10px] text-cyan-300">{elapsed(event.elapsedMs)}</button> : <time dateTime={event.timestamp} className="pt-0.5 font-mono text-[10px] text-slate-500">{elapsed(event.elapsedMs)}</time>}<div className="min-w-0"><div className="flex flex-wrap gap-2 text-[9px] uppercase tracking-wider"><span className={event.level === "error" ? "text-rose-300" : event.level === "warning" ? "text-amber-200" : "text-cyan-300"}>{event.kind}</span>{event.stepIndex !== undefined && <span className="text-slate-500">Step {event.stepIndex + 1}</span>}{event.data?.status !== undefined && <span className="text-slate-400">{String(event.data.status)}</span>}</div><p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-300">{event.message}</p>{event.data && <details className="mt-1"><summary className="cursor-pointer text-[10px] text-slate-500">Event details</summary><pre className="mt-2 whitespace-pre-wrap break-all rounded-md bg-black/20 p-2 font-mono text-[10px] text-slate-400">{JSON.stringify(event.data, null, 2)}</pre></details>}</div></li>)}</ol>}
    {filtered.length > 1000 && <p className="text-[10px] text-slate-500">Showing the first 1,000 matching events. Narrow the filter to inspect later entries.</p>}
  </div>;
}

export default function SnapshotExplorer({ runId, live, steps }: { runId: string; live: boolean; steps: Step[] }) {
  const id = useId();
  const { user } = useAuth();
  const canWrite = can(user?.activeWorkspace, "flows:write");
  const data = useQuery({ queryKey: ["run-inspector", runId], queryFn: () => fetchJson<Inspector>(`/api/runs/${runId}/inspector`), refetchInterval: live ? 2500 : false });
  const [activeId, setActiveId] = useState<string | null>(null), [tab, setTab] = useState<"snapshots" | "timeline" | null>(null), [selectedId, setSelectedId] = useState<string | undefined>(), [search, setSearch] = useState("");
  const [against, setAgainst] = useState("before"), [assertion, setAssertion] = useState("exists"), [draft, setDraft] = useState<unknown>(), [message, setMessage] = useState(""), [saving, setSaving] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoOpen, setVideoOpen] = useState(false), [videoTime, setVideoTime] = useState<number | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const snapshots = data.data?.snapshots || EMPTY_CAPTURES;
  const failedIndex = steps.find((step) => ["failed", "error"].includes(step.status))?.stepIndex;
  const active = snapshots.find((capture) => capture.id === activeId) || snapshots.find((capture) => capture.phase === "after" && capture.stepIndex === failedIndex) || snapshots.find((capture) => capture.phase === "after") || snapshots[0];
  const snapshot = useQuery({ queryKey: ["run-snapshot", runId, active?.id], queryFn: () => fetchJson<{ snapshot: StepSnapshot }>(`/api/runs/${runId}/inspector/snapshots/${active!.id}`), enabled: Boolean(active?.id) });
  const comparison = useQuery({ queryKey: ["run-snapshot-compare", runId, active?.id, against], queryFn: () => fetchJson<Comparison>(`/api/runs/${runId}/inspector/snapshots/${active!.id}/compare?against=${against}`), enabled: Boolean(active?.id) });
  const value = snapshot.data?.snapshot;
  const selected = value?.nodes.find((node) => node.id === selectedId) || value?.nodes.find((node) => value.targetNodeIds.includes(node.id)) || value?.nodes[0];
  const visibleNodes = useMemo(() => (value?.nodes || []).filter((node) => !search || `${node.tag} ${node.selector || ""} ${node.text || ""}`.toLowerCase().includes(search.toLowerCase())).slice(0, 100), [value, search]);
  const selectedTab = tab || (snapshots.length ? "snapshots" : "timeline");
  const provenance = data.data?.provenance;
  const videos = data.data?.artifacts.filter((artifact) => artifact.mimeType.startsWith("video/")) || [];
  const capturedSteps = useMemo(() => [...new Set([...steps.map((step) => step.stepIndex), ...snapshots.map((capture) => capture.stepIndex)])].sort((a, b) => a - b), [snapshots, steps]);
  const seekVideo = (offset: number) => {
    const video = videos[0]; if (!video) return;
    if (video.startElapsedMs === undefined) { setMessage("This recording has no timing origin. Use its controls to inspect the session."); return; }
    if (offset < video.startElapsedMs || video.endElapsedMs !== undefined && offset > video.endElapsedMs) { setMessage("This event occurred outside the recorded video interval."); return; }
    const time = (offset - video.startElapsedMs) / 1000;
    if (videoRef.current && Number.isFinite(videoRef.current.duration) && time > videoRef.current.duration) { setMessage("This event occurred after the recorded video ended."); return; }
    setVideoOpen(true); setVideoTime(time); setMessage("Video aligned approximately using the driver's recording start time.");
    if (videoRef.current) { if (videoRef.current.readyState >= 1) videoRef.current.currentTime = Math.min(time, videoRef.current.duration || time); else videoRef.current.load(); }
  };
  const choose = (capture: Capture) => { setActiveId(capture.id); setSelectedId(undefined); setDraft(undefined); setMessage(""); setTab("snapshots"); };
  async function review(apply: boolean) {
    if (!active || !selected) return;
    setSaving(true); setMessage("");
    try { const result = await fetchJson<{ step?: unknown }>(`/api/runs/${runId}/inspector/assertions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snapshotId: active.id, nodeId: selected.id, assertion, apply }) }); if (apply) { setDraft(undefined); setMessage("Assertion added beside its source step. Future runs use the new flow revision."); } else setDraft(result.step); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Unable to prepare this assertion."); }
    finally { setSaving(false); }
  }
  async function copy(node: SnapshotNode) { try { await navigator.clipboard.writeText(node.selector || ""); setMessage("Selector copied."); } catch { setMessage("Select the displayed selector and copy it using your device's copy command."); } }
  return <section aria-label="Snapshot Explorer" className="mt-5 min-w-0 scroll-mt-32 rounded-2xl border border-[#454a53] bg-[#23272e] shadow-[0_18px_60px_-32px_rgba(0,0,0,.65)]">
    <header className="rounded-t-2xl border-b border-[#454a53] bg-[#2a2f37] px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><h2 className="font-display text-xl font-semibold text-white">Snapshot Explorer</h2></div>
        <span className="rounded-md border border-[#4b515c] bg-[#23272e] px-2.5 py-1.5 font-mono text-xs text-slate-200">{snapshots.length} captures</span>
      </div>
      {provenance && <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300"><span>Attempt <strong className="font-mono font-medium text-white">{provenance.attempt}</strong></span><span>Definition <strong className="font-mono font-medium text-white">v{provenance.revision ?? "—"}</strong></span><span className="min-w-0 max-w-full break-all">{provenance.deviceProfileKey === "desktop" ? provenance.browser : provenance.deviceProfileKey}</span><span>{provenance.environment}</span></div>}
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#454a53] px-4 py-3 sm:px-5">
      <div className="flex gap-1 rounded-lg bg-[#1b1f25] p-1" role="tablist" aria-label="Execution inspector views">
        {(["snapshots", "timeline"] as const).map((view) => <button key={view} id={`${id}-${view}-tab`} type="button" role="tab" aria-selected={selectedTab === view} aria-controls={`${id}-view`} tabIndex={selectedTab === view ? 0 : -1} onKeyDown={(event) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); const next = event.key === "Home" ? "snapshots" : event.key === "End" ? "timeline" : view === "snapshots" ? "timeline" : "snapshots"; setTab(next); document.getElementById(`${id}-${next}-tab`)?.focus(); } }} onClick={() => setTab(view)} className={`min-h-9 rounded-md px-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${selectedTab === view ? "bg-[#414853] text-white shadow-sm" : "text-slate-400 hover:text-white"}`}>{view === "snapshots" ? "Snapshots" : "Failure timeline"}</button>)}
      </div>
      {selectedTab === "snapshots" && snapshots.length > 0 && <button type="button" aria-expanded={inspectorOpen} aria-controls={`${id}-inspector`} onClick={() => setInspectorOpen((open) => !open)} className={`${button} flex items-center gap-2`}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="16" height="14" rx="2" /><path d="M12 3v14" /></svg>{inspectorOpen ? "Hide inspector" : "Show inspector"}</button>}
    </div>
    {data.error && <p role="alert" className="px-4 py-4 text-sm text-rose-200">{data.error.message}</p>}
    {data.isPending && <p role="status" className="px-4 py-8 text-sm text-slate-300">Loading captured execution state…</p>}
    <div id={`${id}-view`} role="tabpanel" aria-labelledby={`${id}-${selectedTab}-tab`}>
      {selectedTab === "timeline" ? <div className="p-4 sm:p-5"><EventTimeline events={data.data?.events || []} stepIndex={active?.stepIndex} onSeek={videos.length ? seekVideo : undefined} /></div> : !snapshots.length ? <div className="m-4 rounded-xl border border-dashed border-[#4b515c] bg-[#292e36] px-5 py-10 text-center"><p className="text-sm font-medium text-slate-200">{live ? "Waiting for the first capture" : "No captured state for this attempt"}</p><p className="mx-auto mt-2 max-w-lg text-xs leading-6 text-slate-400">{live ? "Before and after captures will appear as the test executes." : "No DOM or native hierarchy captures were retained for this run. New browser and supported mobile runs collect them automatically."}</p></div> : <div className={`grid min-w-0 lg:grid-cols-[208px_minmax(0,1fr)] ${inspectorOpen ? "2xl:grid-cols-[208px_minmax(0,1fr)_320px]" : ""}`}>
        <nav aria-label="Captured steps" className={`min-w-0 border-b border-[#454a53] bg-[#1f2329] p-3 lg:rounded-bl-2xl lg:border-b-0 lg:border-r ${inspectorOpen ? "lg:row-span-2 2xl:row-span-1" : ""}`}>
          <div className="mb-3 flex items-center justify-between px-1"><h3 className="text-[10px] font-semibold uppercase tracking-[.15em] text-slate-400">Test steps</h3><span className="font-mono text-[11px] text-slate-400">{capturedSteps.length}</span></div>
          <div className="flex gap-2 overflow-auto pb-1 lg:max-h-[780px] lg:flex-col lg:pb-0">
            {capturedSteps.map((index) => {
              const step = steps.find((item) => item.stepIndex === index);
              const failed = step?.status === "failed" || step?.status === "error";
              const current = active?.stepIndex === index;
              return <div key={index} className={`w-[174px] shrink-0 rounded-lg border p-3 lg:w-auto ${current ? "border-cyan-400/50 bg-[#303a44]" : "border-[#383e47] bg-[#272c34]"}`}>
                <div className="flex min-w-0 items-center gap-2"><span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded font-mono text-[11px] ${failed ? "bg-rose-400/15 text-rose-200" : current ? "bg-cyan-400/15 text-cyan-200" : "bg-[#393f49] text-slate-200"}`}>{String(index + 1).padStart(2, "0")}</span><p className="truncate text-xs font-semibold text-slate-100">{step?.action || "step"}</p><span className={`ml-auto h-1.5 w-1.5 shrink-0 rounded-full ${failed ? "bg-rose-400" : step?.status === "passed" || step?.status === "healed" ? "bg-emerald-400" : "bg-slate-500"}`} aria-label={step?.status || "Captured"} /></div>
                {step?.selector && <p title={step.selector} className="mt-2 truncate font-mono text-[10px] text-slate-400">{step.selector}</p>}
                <div className="mt-3 grid grid-cols-2 gap-1">{(["before", "after"] as const).map((phase) => {
                  const capture = snapshots.findLast((item) => item.stepIndex === index && item.phase === phase);
                  return <button type="button" key={phase} disabled={!capture} onClick={() => capture && choose(capture)} aria-label={`Step ${index + 1} ${phase} snapshot`} aria-pressed={Boolean(capture && active?.id === capture.id)} className={`min-h-8 rounded px-2 text-[11px] font-medium capitalize focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-30 ${capture && active?.id === capture.id ? "bg-cyan-300 text-[#132129]" : "bg-[#3a414b] text-slate-200 hover:bg-[#47515e]"}`}>{phase}</button>;
                })}</div>
                {!snapshots.some((capture) => capture.stepIndex === index) && <a href={`#run-step-${index}`} className="mt-2 block text-[10px] leading-5 text-slate-300 underline underline-offset-2">No capture · view step result</a>}
              </div>;
            })}
          </div>
        </nav>
        <div className="min-w-0 space-y-3 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs"><p className="font-medium text-slate-100">Step {(active?.stepIndex ?? 0) + 1} <span className="mx-1 text-slate-500">/</span> <span className="capitalize text-cyan-200">{active?.phase}</span></p><span className="font-mono text-[10px] text-slate-400">+{elapsed(active?.elapsedMs || 0)} · {active?.nodeCount} elements</span></div>
          {snapshot.error && <p role="alert" className="rounded-lg border border-amber-300/30 bg-[#393225] p-3 text-xs text-amber-100">{snapshot.error.message}</p>}
          {snapshot.isFetching && <p role="status" className="text-xs text-slate-300">Restoring captured state…</p>}
          {value && <SnapshotViewport snapshot={value} runId={runId} selected={selected?.id} onSelect={(nodeId) => { setSelectedId(nodeId); setDraft(undefined); setMessage(""); setInspectorOpen(true); }} />}
          {value && (value.truncated || value.warnings.length > 0) && <details className="rounded-lg border border-amber-300/20 px-3 py-2 text-xs text-amber-200"><summary className="cursor-pointer">Capture notes{value.truncated ? " · bounded capture" : ""}</summary><ul className="mt-2 space-y-1 leading-5">{value.truncated && <li>Large document truncated to keep capture size bounded.</li>}{value.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
          <p className="px-0.5 text-[11px] leading-5 text-slate-400">{active?.capturedAt && <>Captured {new Date(active.capturedAt).toLocaleTimeString()} · </>}Select an element in the preview to inspect its recorded state.</p>
        </div>
        {inspectorOpen && <aside id={`${id}-inspector`} aria-label="Snapshot inspection tools" className="min-w-0 border-t border-[#454a53] bg-[#282d35] lg:col-start-2 2xl:col-start-auto 2xl:max-h-[920px] 2xl:overflow-y-auto 2xl:border-l 2xl:border-t-0">
          {value && <>
            <div className="border-b border-[#454a53] p-4"><label className="mb-2 block text-xs font-semibold text-slate-200" htmlFor={`${id}-node-search`}>Find a captured element</label><input id={`${id}-node-search`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Selector, element, or text…" className={`${field} w-full`} /><ul aria-label="Captured element tree" className="mt-3 max-h-48 space-y-1 overflow-auto">{visibleNodes.map((node) => <li key={node.id}><button type="button" onClick={() => { setSelectedId(node.id); setDraft(undefined); }} className={`w-full min-w-0 rounded-md border px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${selected?.id === node.id ? "border-cyan-400/40 bg-[#354550] text-cyan-100" : "border-transparent bg-[#23272e] text-slate-300 hover:bg-[#353c46]"}`}><span className="block truncate font-mono text-[11px]">&lt;{node.tag}&gt; {node.selector}</span>{node.text && <span className="mt-1 block truncate text-[11px] text-slate-400">{node.text}</span>}</button></li>)}</ul>{!visibleNodes.length && <p className="mt-3 text-xs text-slate-400">No captured elements match your search.</p>}</div>
            <div className="border-b border-[#454a53] p-4"><h3 className="text-sm font-semibold text-white">Element inspector</h3>{selected && <><code className="mt-2 block whitespace-pre-wrap break-all font-mono text-[11px] text-cyan-200">{selected.selector || selected.tag}</code>{selected.selector && <button type="button" onClick={() => copy(selected)} className="mt-2 text-xs font-medium text-slate-300 hover:text-cyan-200">Copy selector</button>}<pre className="mt-3 max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#1e2228] p-3 font-mono text-[11px] leading-5 text-slate-300">{JSON.stringify({ text: selected.text, attributes: selected.attrs, bounds: selected.rect }, null, 2)}</pre>{canWrite && selected.selector && <div className="mt-3 space-y-2"><select aria-label="Captured assertion type" value={assertion} onChange={(event) => { setAssertion(event.target.value); setDraft(undefined); }} className={`${field} w-full`}><option value="exists">Element exists</option><option value="visible">Element is visible</option><option value="text_equals">Text equals captured value</option><option value="value_equals">Input equals captured value</option></select><button type="button" onClick={() => review(false)} disabled={saving} className={`${button} w-full border-cyan-400/40 text-cyan-100`}>Review assertion</button></div>}</>}</div>
          </>}
          <div className="p-4"><h3 className="text-sm font-semibold text-white">State changes</h3><select aria-label="Snapshot comparison" value={against} onChange={(event) => setAgainst(event.target.value)} className={`${field} mt-3 w-full`}><option value="before">Against before state</option><option value="passing">Against last passing run</option></select>{comparison.data?.available && comparison.data.delta ? <><div className="mt-3 flex flex-wrap gap-3 font-mono text-[11px]"><span className="text-emerald-200">+{comparison.data.delta.added} added</span><span className="text-rose-200">−{comparison.data.delta.removed} removed</span><span className="text-amber-100">~{comparison.data.delta.changed} changed</span></div>{comparison.data.baselineRunId && comparison.data.baselineRunId !== runId && <a href={`/dashboard/runs/${comparison.data.baselineRunId}`} className="mt-3 inline-block text-xs text-cyan-200 underline-offset-4 hover:underline">View matching passing run ↗</a>}<ul className="mt-3 max-h-60 space-y-2 overflow-auto">{comparison.data.delta.items.map((item, index) => <li key={index} className="rounded-lg border border-[#3d444f] bg-[#20242b] p-3 text-[11px] text-slate-300"><code className="block break-all text-slate-100">{item.selector}</code><span className="mt-1 block text-slate-400">{item.kind}{item.fields.length ? ` · ${item.fields.join(", ")}` : ""}</span>{item.before !== undefined && <p className="mt-2 break-words text-rose-200">− {item.before}</p>}{item.after !== undefined && <p className="mt-1 break-words text-emerald-200">+ {item.after}</p>}</li>)}</ul></> : <p className="mt-3 text-xs leading-6 text-slate-400">{comparison.error?.message || comparison.data?.reason || "Comparing retained captures…"}</p>}</div>
        </aside>}
      </div>}
    </div>
    {(Boolean(draft) || message || !!data.data?.warnings.length || !!data.data?.artifacts.some((artifact) => artifact.mimeType.startsWith("video/") || ["device-log", "page-source"].includes(artifact.category))) && <div className="space-y-4 border-t border-[#454a53] p-4 sm:p-5">
      {Boolean(draft) && <div className="rounded-xl border border-cyan-300/40 bg-[#293b43] p-4"><h3 className="text-sm font-semibold text-cyan-100">Review captured assertion</h3><p className="mt-2 text-xs leading-6 text-slate-300">This inserts an assertion beside the captured action in the flow. Review literal values; generated test data may need a variable.</p><pre className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#1d282f] p-3 font-mono text-xs text-slate-200">{JSON.stringify(draft, null, 2)}</pre><div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => review(true)} disabled={saving} className={`${button} border-cyan-400/50 text-cyan-100`}>{saving ? "Saving…" : "Add assertion to flow"}</button><button type="button" onClick={() => setDraft(undefined)} className={button}>Cancel</button></div></div>}
      {message && <p role="status" className="break-words text-xs leading-6 text-cyan-100">{message}</p>}
      {!!data.data?.warnings.length && <p className="text-xs leading-6 text-amber-100">{data.data.warnings.join(" ")}</p>}
      {!!data.data?.artifacts.some((artifact) => artifact.mimeType.startsWith("video/") || ["device-log", "page-source"].includes(artifact.category)) && <details open={videoOpen} onToggle={(event) => setVideoOpen(event.currentTarget.open)}><summary className="cursor-pointer text-sm font-medium text-slate-200">Session video and device logs</summary><div className="mt-3 space-y-3">{videos.map((artifact, index) => <video key={artifact.id} ref={index === 0 ? videoRef : undefined} onLoadedMetadata={(event) => { if (index === 0 && videoTime !== null) { if (Number.isFinite(event.currentTarget.duration) && videoTime > event.currentTarget.duration) setMessage("This event occurred after the recorded video ended."); else event.currentTarget.currentTime = videoTime; } }} controls preload="none" className="max-h-80 w-full rounded-lg bg-black" src={artifact.downloadUrl} />)}{data.data?.artifacts.filter((artifact) => ["device-log", "page-source"].includes(artifact.category)).map((artifact) => <a key={artifact.id} href={artifact.downloadUrl} className="mr-4 inline-block text-xs text-cyan-200">Download {artifact.category} ↓</a>)}</div></details>}
    </div>}
  </section>;
}
