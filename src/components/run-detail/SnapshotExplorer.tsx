import { can } from "@/lib/permissions";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import { capturedActual, stepDuration, type ReviewStep } from "@/lib/run-review";
import { StatusIcon, titleCase } from "../run-history/presentation";
import { renderSnapshotDocument, type ExecutionEvent, type SnapshotDelta, type SnapshotNode, type StepSnapshot } from "@/lib/snapshots";

export type Capture = { id: string; stepIndex: number; stepId: string; phase: "before" | "after"; elapsedMs: number; kind: "dom" | "native"; nodeCount: number; capturedAt: string; truncated: boolean; byteSize: number };
type Artifact = { id: string; category: string; mimeType: string; byteSize: number; downloadUrl: string; startElapsedMs?: number; endElapsedMs?: number };
export type Inspector = { provenance: { attempt: number; revision?: number; definitionHash?: string; browser: string; deviceProfileKey: string; environment: string; appBuildId?: string | null }; snapshots: Capture[]; events: ExecutionEvent[]; artifacts: Artifact[]; warnings: string[] };
export type SnapshotMode = "before" | "after" | "diff";
// The mode is the reviewer's choice and outlives a step change, so it can ask
// for a capture that the selected step does not have.
export function resolveMode(captures: Capture[], mode: SnapshotMode): SnapshotMode {
  const has = (phase: Capture["phase"]) => captures.some((capture) => capture.phase === phase);
  if (mode === "diff" && has("before") && has("after")) return mode;
  if (mode === "before" && has("before")) return mode;
  return has("after") ? "after" : "before";
}
type Comparison = { available: boolean; mode: string; reason?: string; baselineRunId?: string; baselineCapturedAt?: string; delta?: SnapshotDelta };
const button = "rounded-lg border border-[#454a53] bg-[#292d34] px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-cyan-400/60 hover:bg-[#343a43] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-40";
const field = "min-w-0 rounded-lg border border-[#454a53] bg-[#20242b] px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400";
const elapsed = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

export function SnapshotViewport({ snapshot, runId, selected, failed = false, changes, onSelect, scrollPosition, onViewportScroll }: { snapshot: StepSnapshot; runId: string; selected?: string; failed?: boolean; changes?: SnapshotNode[]; onSelect: (id: string) => void; scrollPosition?: { x: number; y: number }; onViewportScroll?: (position: { x: number; y: number }) => void }) {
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
  const html = useMemo(() => snapshot.kind === "dom" ? renderSnapshotDocument(snapshot, selected, failed ? "#dc2626" : undefined) : "", [snapshot, selected, failed]);
  const highlighted = snapshot.nodes.find((node) => node.id === selected);
  const pick = (event: React.MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / scale, y = (event.clientY - box.top) / scale;
    const candidates = snapshot.nodes.filter((node) => node.rect.width > 0 && node.rect.height > 0 && x >= node.rect.x && y >= node.rect.y && x <= node.rect.x + node.rect.width && y <= node.rect.y + node.rect.height && node.style.display !== "none" && node.style.visibility !== "hidden");
    candidates.sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height);
    if (candidates[0]) onSelect(candidates[0].id);
  };
  const viewport = <div className="rr-viewport min-w-0 overflow-hidden rounded-xl border border-[#454a53] bg-[#e7e9ec]">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#454a53] bg-[#282d34] px-3 py-2.5">
      <div className="flex items-center gap-3"><select aria-label="Snapshot zoom" value={zoom} onChange={(event) => setZoom(event.target.value === "fit" ? "fit" : Number(event.target.value))} className={field}><option value="fit">Fit width</option>{[50, 75, 100, 125, 150, 200].map((percent) => <option key={percent} value={percent}>{percent}%</option>)}</select><span aria-live="polite" className="font-mono text-xs text-slate-300">{Math.round(scale * 100)}%</span><button type="button" onClick={() => setZoom(100)} className="hidden text-xs text-slate-200 hover:text-cyan-200 sm:block">Actual size</button></div>
      <button ref={expandToggle} type="button" onClick={() => { if (!expanded) placeholderHeight.current = container.current?.parentElement?.getBoundingClientRect().height || 0; setExpanded((value) => !value); }} className={`${button} flex items-center gap-2`} aria-expanded={expanded}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">{expanded ? <path d="M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6" /> : <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />}</svg>{expanded ? "Exit expanded preview" : "Expand preview"}</button>
    </div>
    <div ref={container} role="region" aria-label="Snapshot canvas" tabIndex={0} onScroll={onViewportScroll ? (event) => { const element = event.currentTarget; onViewportScroll({ x: element.scrollLeft / Math.max(1, element.scrollWidth - element.clientWidth), y: element.scrollTop / Math.max(1, element.scrollHeight - element.clientHeight) }); } : undefined} className="rr-canvas overflow-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-500" style={{ maxHeight: expanded ? "calc(100dvh - 180px)" : "var(--rr-canvas, clamp(360px, 62vh, 900px))" }}><div className="relative" style={{ width: snapshot.viewport.width * scale, height: snapshot.viewport.height * scale }}>
      {snapshot.kind === "dom" ? <iframe title="Captured DOM preview" sandbox="" referrerPolicy="no-referrer" srcDoc={html} tabIndex={-1} className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white" style={{ width: snapshot.viewport.width, height: snapshot.viewport.height, transform: `scale(${scale})` }} /> : <img alt="Native step screenshot" src={`/api/runs/${runId}/steps/${snapshot.stepIndex}/image`} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />}
      <button type="button" aria-label="Inspect captured element" onClick={pick} className="absolute inset-0 cursor-crosshair bg-transparent" />
      {changes?.map((node) => <div key={node.id} data-change aria-hidden="true" className="pointer-events-none absolute border-2 border-dashed border-amber-600" style={{ left: node.rect.x * scale - 3, top: node.rect.y * scale - 3, width: node.rect.width * scale + 6, height: node.rect.height * scale + 6 }} />)}
      {highlighted && highlighted.rect.width > 0 && <div aria-hidden="true" data-highlight={failed ? "failed" : "selected"} className={`pointer-events-none absolute border-2 ${failed ? "border-red-600 bg-red-500/10" : "border-cyan-500 bg-cyan-400/10"}`} style={{ left: highlighted.rect.x * scale, top: highlighted.rect.y * scale, width: highlighted.rect.width * scale, height: highlighted.rect.height * scale }} />}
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

// What the step did, in words. The status icon beside it carries the verdict.
function resultText({ step, isCheck, expected }: ReviewStep, failedStep?: number) {
  if (step.status === "skipped") return failedStep === undefined ? "Skipped" : `Skipped. Step ${failedStep + 1} failed first.`;
  if (step.status === "pending") return "Waiting for a result";
  if (step.status === "captured") return "No result recorded";
  if (isCheck) return expected || "Check " + step.status;
  return titleCase(step.action) + " completed" + (step.status === "healed" ? " with a healed selector" : "");
}

export default function SnapshotExplorer({ runId, data, review: row, captures, mode, timeline, preview, failedStep, inspectorOpen, setInspectorOpen }: {
  runId: string; data: Inspector; review?: ReviewStep; captures: Capture[]; mode: SnapshotMode; timeline: boolean;
  // Replaces the snapshot, for a screenshot or a step that did not run.
  preview?: ReactNode; failedStep?: number; inspectorOpen: boolean; setInspectorOpen: (open: boolean) => void;
}) {
  const id = useId();
  const { user } = useAuth();
  const canWrite = can(user?.activeWorkspace, "flows:write");
  const [selectedId, setSelectedId] = useState<string | undefined>(), [search, setSearch] = useState("");
  const [against, setAgainst] = useState("before"), [assertion, setAssertion] = useState("exists"), [drafted, setDrafted] = useState<{ key: string; step: unknown }>(), [message, setMessage] = useState(""), [saving, setSaving] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoOpen, setVideoOpen] = useState(false), [videoTime, setVideoTime] = useState<number | null>(null);
  const tools = useRef<HTMLElement>(null);
  const step = row?.step;
  const failed = !!step && ["failed", "error"].includes(step.status);
  const shown = resolveMode(captures, mode);
  const after = captures.findLast(capture => capture.phase === "after");
  const active = shown === "before" ? captures.findLast(capture => capture.phase === "before") : after;
  // State changes describe the step, so they do not depend on the state shown.
  const compared = after || active;
  const snapshot = useQuery({ queryKey: ["run-snapshot", runId, active?.id], queryFn: () => fetchJson<{ snapshot: StepSnapshot }>(`/api/runs/${runId}/inspector/snapshots/${active!.id}`), enabled: !timeline && Boolean(active?.id) });
  const comparison = useQuery({ queryKey: ["run-snapshot-compare", runId, compared?.id, against], queryFn: () => fetchJson<Comparison>(`/api/runs/${runId}/inspector/snapshots/${compared!.id}/compare?against=${against}`), enabled: !timeline && (inspectorOpen || shown === "diff") && Boolean(compared?.id) });
  const value = snapshot.data?.snapshot;
  // Shares its cache entry with the preview unless the before state is shown.
  const outcome = useQuery({ queryKey: ["run-snapshot", runId, after?.id], queryFn: () => fetchJson<{ snapshot: StepSnapshot }>(`/api/runs/${runId}/inspector/snapshots/${after!.id}`), enabled: !timeline && inspectorOpen && failed && Boolean(after) });
  const selected = value?.nodes.find((node) => node.id === selectedId) || value?.nodes.find((node) => value.targetNodeIds.includes(node.id) && !["html", "body"].includes(node.tag));
  const changes = useMemo(() => {
    if (shown !== "diff" || !value || !comparison.data?.delta) return [];
    const changed = new Set(comparison.data.delta.items.filter((item) => item.kind !== "removed").map((item) => item.selector));
    return value.nodes.filter((node) => changed.has(node.selector || node.id) && node.rect.width > 0 && node.rect.height > 0 && !["html", "body"].includes(node.tag));
  }, [shown, value, comparison.data]);
  // A draft belongs to one element in one capture. Never offer it for another.
  const draftKey = [active?.id, selected?.id, assertion].join(":");
  const draft = drafted?.key === draftKey ? drafted.step : undefined;
  const setDraft = (step: unknown) => setDrafted(step === undefined ? undefined : { key: draftKey, step });
  useEffect(() => { setSelectedId(undefined); setMessage(""); }, [active?.id]);
  const visibleNodes = useMemo(() => (value?.nodes || []).filter((node) => !search || `${node.tag} ${node.selector || ""} ${node.text || ""}`.toLowerCase().includes(search.toLowerCase())).slice(0, 100), [value, search]);
  const videos = data.artifacts.filter((artifact) => artifact.mimeType.startsWith("video/"));
  const seekVideo = (offset: number) => {
    const video = videos[0]; if (!video) return;
    if (video.startElapsedMs === undefined) { setMessage("This recording has no timing origin. Use its controls to inspect the session."); return; }
    if (offset < video.startElapsedMs || video.endElapsedMs !== undefined && offset > video.endElapsedMs) { setMessage("This event occurred outside the recorded video interval."); return; }
    const time = (offset - video.startElapsedMs) / 1000;
    if (videoRef.current && Number.isFinite(videoRef.current.duration) && time > videoRef.current.duration) { setMessage("This event occurred after the recorded video ended."); return; }
    setVideoOpen(true); setVideoTime(time); setMessage("Video aligned approximately using the driver's recording start time.");
    if (videoRef.current) { if (videoRef.current.readyState >= 1) videoRef.current.currentTime = Math.min(time, videoRef.current.duration || time); else videoRef.current.load(); }
  };
  async function review(apply: boolean) {
    if (!active || !selected) return;
    setSaving(true); setMessage("");
    try { const result = await fetchJson<{ step?: unknown }>(`/api/runs/${runId}/inspector/assertions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snapshotId: active.id, nodeId: selected.id, assertion, apply }) }); if (apply) { setDraft(undefined); setMessage("Assertion added beside its source step. Future runs use the new flow revision."); } else setDraft(result.step); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Unable to prepare this assertion."); }
    finally { setSaving(false); }
  }
  async function copy(selector: string) { try { await navigator.clipboard.writeText(selector); setMessage("Selector copied."); } catch { setMessage("Select the displayed selector and copy it using your device's copy command."); } }
  const inspect = (nodeId: string) => { setSelectedId(nodeId); setDraft(undefined); setMessage(""); setInspectorOpen(true); if (tools.current) tools.current.scrollTop = 0; };
  const selector = selected?.selector || (selected ? "" : step?.selector);
  const actual = row && outcome.data ? capturedActual(row, outcome.data.snapshot) : null;
  const delta = comparison.data?.available ? comparison.data.delta : undefined;
  const recordings = data.artifacts.some((artifact) => artifact.mimeType.startsWith("video/") || ["device-log", "page-source"].includes(artifact.category));
  const media = <>
    {!!data.warnings.length && <p className="text-xs leading-6 text-amber-100">{data.warnings.join(" ")}</p>}
    {recordings && <details open={videoOpen} onToggle={(event) => setVideoOpen(event.currentTarget.open)}><summary className="cursor-pointer text-sm font-medium text-slate-200">Session video and device logs</summary><div className="mt-3 space-y-3">{videos.map((artifact, index) => <video key={artifact.id} ref={index === 0 ? videoRef : undefined} onLoadedMetadata={(event) => { if (index === 0 && videoTime !== null) { if (Number.isFinite(event.currentTarget.duration) && videoTime > event.currentTarget.duration) setMessage("This event occurred after the recorded video ended."); else event.currentTarget.currentTime = videoTime; } }} controls preload="none" className="max-h-80 w-full rounded-lg bg-black" src={artifact.downloadUrl} />)}{data.artifacts.filter((artifact) => ["device-log", "page-source"].includes(artifact.category)).map((artifact) => <a key={artifact.id} href={artifact.downloadUrl} className="mr-4 inline-block text-xs text-cyan-200">Download {artifact.category} ↓</a>)}</div></details>}
  </>;
  const status = message && <p role="status" className="break-words text-xs leading-6 text-cyan-100">{message}</p>;
  if (timeline) return <div className="rr-inspector space-y-4 p-4"><EventTimeline events={data.events} stepIndex={step?.stepIndex} onSeek={videos.length ? seekVideo : undefined} />{status}{media}</div>;
  return <div className="rr-inspector rr-workbench" data-inspector={inspectorOpen}>
    <div className="rr-preview">
      {preview ?? <>
        {!active && <p className="text-xs text-slate-300">No page state was retained for this step.</p>}
        {snapshot.error && <p role="alert" className="rounded-lg border border-amber-300/30 bg-[#393225] p-3 text-xs text-amber-100">{snapshot.error.message}</p>}
        {snapshot.isPending && active && <p role="status" className="text-xs text-slate-300">Restoring captured state…</p>}
        {value && <SnapshotViewport snapshot={value} runId={runId} selected={selected?.id} failed={failed && !!selected && value.targetNodeIds.includes(selected.id)} changes={changes} onSelect={inspect} />}
        {value && (value.truncated || value.warnings.length > 0) && <details className="rounded-lg border border-amber-300/20 px-3 py-2 text-xs text-amber-200"><summary className="cursor-pointer">Capture notes{value.truncated ? " · bounded capture" : ""}</summary><ul className="mt-2 space-y-1 leading-5">{value.truncated && <li>Large document truncated to keep capture size bounded.</li>}{value.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        {active && <p className="px-0.5 text-[11px] leading-5 text-slate-400">+{elapsed(active.elapsedMs)} · {active.nodeCount} elements · Captured {new Date(active.capturedAt).toLocaleTimeString()}</p>}
      </>}
      {media}
    </div>
    {inspectorOpen && <aside id="run-inspector" ref={tools} aria-label="Snapshot inspection tools" className="rr-aside">
      {failed && row && <section aria-label="Failure" className="rr-failure">
        <h3>Failure</h3>
        <p>{row.step.errorMessage || titleCase(row.step.status)}</p>
        {row.isCheck && <dl>
          <dt>Expected</dt><dd>{row.expected || "Not recorded"}</dd>
          <dt>Actual</dt><dd>{actual || (after && outcome.isPending ? "Restoring…" : "Not captured")}</dd>
        </dl>}
        {actual && <small>Actual is read from the capture after this step.</small>}
      </section>}
      <section>
        <h3>Element inspector</h3>
        {selector || selected ? <div className="rr-element"><code>{selector || selected?.tag}</code>{selector && <button type="button" className="rr-btn" onClick={() => copy(selector)}>Copy selector</button>}</div> : <p>This step has no target element.</p>}
        <dl>
          {selected?.text && <><dt>Text</dt><dd>{selected.text}</dd></>}
          {step && <><dt>Action</dt><dd>{step.action}</dd><dt>Duration</dt><dd>{stepDuration(step)}</dd></>}
        </dl>
        {selected && <details><summary>Attributes and bounds</summary><pre>{JSON.stringify({ attributes: selected.attrs, bounds: selected.rect }, null, 2)}</pre></details>}
        {canWrite && selected?.selector && <div className="rr-assert"><select aria-label="Captured assertion type" value={assertion} onChange={(event) => { setAssertion(event.target.value); setDraft(undefined); }} className={field}><option value="exists">Element exists</option><option value="visible">Element is visible</option><option value="text_equals">Text equals captured value</option><option value="value_equals">Input equals captured value</option></select><button type="button" className="rr-btn" onClick={() => review(false)} disabled={saving}>Review assertion</button></div>}
        {Boolean(draft) && <div className="rounded-xl border border-cyan-300/40 bg-[#293b43] p-4"><h3 className="text-sm font-semibold text-cyan-100">Review captured assertion</h3><p className="mt-2 text-xs leading-6 text-slate-300">This inserts an assertion beside the captured action in the flow. Review literal values. Generated test data may need a variable.</p><pre className="mt-3 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#1d282f] p-3 font-mono text-xs text-slate-200">{JSON.stringify(draft, null, 2)}</pre><div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={() => review(true)} disabled={saving} className={`${button} border-cyan-400/50 text-cyan-100`}>{saving ? "Saving…" : "Add assertion to flow"}</button><button type="button" onClick={() => setDraft(undefined)} className={button}>Cancel</button></div></div>}
        {status}
      </section>
      {row && !failed && <section><h3>Result</h3><p className="rr-result rr-status" data-status={row.step.status}><StatusIcon status={row.step.status} />{resultText(row, failedStep)}</p></section>}
      <section>
        <h3>State changes</h3>
        {!compared ? <p>{step?.status === "skipped" ? "Nothing recorded. The step did not run." : "No page state was retained for this step."}</p> : <>
          <select aria-label="Snapshot comparison" value={against} onChange={(event) => setAgainst(event.target.value)} className={`${field} w-full`}><option value="before">Against before state</option><option value="passing">Against last passing run</option></select>
          {!delta ? <p>{comparison.error?.message || comparison.data?.reason || "Comparing retained captures…"}</p>
            : !delta.added && !delta.removed && !delta.changed ? <p>{against === "before" ? "No changes from the before state." : "No changes from the last passing run."}</p>
            : <><div className="mt-3 flex flex-wrap gap-3 font-mono text-[11px]"><span className="text-emerald-200">+{delta.added} added</span><span className="text-rose-200">−{delta.removed} removed</span><span className="text-amber-100">~{delta.changed} changed</span></div>{comparison.data?.baselineRunId && comparison.data?.baselineRunId !== runId && <a href={`/dashboard/runs/${comparison.data?.baselineRunId}`} className="mt-3 inline-block text-xs text-cyan-200 underline-offset-4 hover:underline">View matching passing run ↗</a>}<ul className="mt-3 max-h-60 space-y-2 overflow-auto">{delta.items.map((item, index) => <li key={index} className="rounded-lg border border-[#3d444f] bg-[#20242b] p-3 text-[11px] text-slate-300"><code className="block break-all text-slate-100">{item.selector}</code><span className="mt-1 block text-slate-400">{item.kind}{item.fields.length ? ` · ${item.fields.join(", ")}` : ""}</span>{item.before !== undefined && <p className="mt-2 break-words text-rose-200">− {item.before}</p>}{item.after !== undefined && <p className="mt-1 break-words text-emerald-200">+ {item.after}</p>}</li>)}</ul></>}
        </>}
      </section>
      {value && <section><label htmlFor={`${id}-node-search`}>Find a captured element</label><input id={`${id}-node-search`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Selector, element, or text…" className={`${field} w-full`} /><ul aria-label="Captured element tree" className="mt-3 max-h-48 space-y-1 overflow-auto">{visibleNodes.map((node) => <li key={node.id}><button type="button" onClick={() => inspect(node.id)} className={`w-full min-w-0 rounded-md border px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${selected?.id === node.id ? "border-cyan-400/40 bg-[#354550] text-cyan-100" : "border-transparent bg-[#23272e] text-slate-300 hover:bg-[#353c46]"}`}><span className="block truncate font-mono text-[11px]">&lt;{node.tag}&gt; {node.selector}</span>{node.text && <span className="mt-1 block truncate text-[11px] text-slate-400">{node.text}</span>}</button></li>)}</ul>{!visibleNodes.length && <p className="mt-3 text-xs text-slate-400">No captured elements match your search.</p>}</section>}
    </aside>}
  </div>;
}
