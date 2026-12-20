import { useDraftProject, ProjectSelect } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import Icon from "./navbar/Icon";
import RecorderSetup from "./cloud-recorder/RecorderSetup";
import RecordedSteps, { hasTarget, type RecordedStep } from "./cloud-recorder/RecordedSteps";
import "./cloud-recorder/recorder.css";
import { ModeSwitch, SelectionBar, TargetOverlay, ToolIcon, viewport } from "./cloud-recorder/Inspector";
import { useInspection } from "./cloud-recorder/useInspection";
import type { InspectionMessage } from "@/lib/browser-cloud/inspection";
import type { ReviewRules } from "@/lib/addons";
import { reviewSteps, type ReviewNote } from "@/lib/step-review";

type ServerMessage =
  | InspectionMessage
  | { type: "recording-error"; reason: "launch" | "navigation" }
  | { type: "frame"; data: string; metadata: unknown; sessionId: number }
  | { type: "step"; step: RecordedStep }
  | { type: "recording-session"; sessionId: string; selectorAdvisorActive?: boolean; reviewRules?: ReviewRules }
  | { type: "contexts"; tabs: Array<{ name: string; active: boolean; url: string }> };

type ConnectionStatus = "idle" | "connecting" | "recording" | "stopped" | "error";

function RecordingTime({ live }: { live: boolean }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!live) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return (
    <time dateTime={"PT" + elapsed + "S"}>
      {String(Math.floor(elapsed / 60)).padStart(2, "0")}:{String(elapsed % 60).padStart(2, "0")}
    </time>
  );
}

export default function CloudRecorderClient() {
  const { user } = useAuth();
  const workspaceId = user?.activeWorkspace?.id;
  const editable = can(user?.activeWorkspace, "flows:write");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [recordingTabs, setRecordingTabs] = useState<Array<{ name: string; active: boolean; url: string }>>([]);
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [steps, setSteps] = useState<RecordedStep[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  const [creationProject, setCreationProject] = useDraftProject();
  const [flowName, setFlowName] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  // Server-issued id for the rrweb event-stream buffer captured during this
  // recording. Sent in the save-flow body so the backend can migrate the
  // buffer to a FlowSnapshot row attached to the new flow.
  const [recordingSessionId, setRecordingSessionId] = useState<string | null>(null);
  const [advisorActive, setAdvisorActive] = useState(false);
  const [reviewRules, setReviewRules] = useState<ReviewRules>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editSelector, setEditSelector] = useState("");
  const [editValue, setEditValue] = useState("");

  function deleteStep(id: string) {
    if (tools.selection?.stepId === id) tools.clear();
    setSteps((prev) => prev.filter((s) => s.id !== id));
    if (editingId === id) {
      setEditingId(null);
    }
  }

  function beginEdit(step: RecordedStep) {
    setEditingId(step.id ?? null);
    if (live && hasTarget(step)) tools.pinStep(step);
    setEditSelector(step.selector);
    setEditValue(step.value ?? "");
  }

  function updateSelector(step: RecordedStep, selector: string) {
    setEditSelector(selector);
    if (live && step.action !== "navigate") {
      if (selector.trim()) tools.pinStep({ ...step, selector });
      else tools.clear();
    }
  }

  function cancelEdit() {
    tools.clear();
    setEditingId(null);
  }

  function saveEdit() {
    if (!editingId) return;
    const match =
      tools.selection?.stepId === editingId &&
      tools.result?.selector === editSelector &&
      tools.result?.status === "match" &&
      tools.result.count === 1
        ? tools.result
        : null;
    setSteps((prev) =>
      prev.map((step) => {
        if (step.id !== editingId) return step;
        const updated = { ...step, selector: editSelector, value: editValue || undefined };
        if (step.selector !== editSelector && hasTarget(step)) {
          updated.text_content = step.sensitive ? undefined : match?.text?.slice(0, 60);
          updated.tag_name = match?.tag ?? "";
        }
        return updated;
      }),
    );
    setEditingId(null);
  }

  const drawFrame = useCallback((dataUrl: string) => {
    const canvas = canvasRef.current;
    const img = (imgRef.current ??= new Image());
    if (!canvas || !img) return;
    img.onload = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = `data:image/jpeg;base64,${dataUrl}`;
  }, []);

  const sendMessage = useCallback((msg: object) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const live = status === "recording";
  const review = useMemo(() => {
    const byStep = new Map<number, ReviewNote[]>();
    for (const note of reviewSteps(steps, reviewRules, status === "stopped" || status === "error")) {
      const group = byStep.get(note.index) ?? [];
      group.push(note);
      byStep.set(note.index, group);
    }
    return byStep;
  }, [steps, reviewRules, status]);
  const tools = useInspection(live, sendMessage);
  const { frameChanged, receive, clear, interact } = tools;
  useEffect(() => {
    if (live && window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus({ preventScroll: true });
  }, [live]);

  const closeSession = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" }));
    ws?.close();
    if (imgRef.current) imgRef.current.onload = null;
    imgRef.current = null;
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      closeSession();
    };
  }, [closeSession]);

  function startRecording(targetUrl: string) {
    if (!editable || wsRef.current || steps.length) return;
    setUrl(targetUrl);
    setFlowName("");
    setErrorMessage("");
    setSteps([]);
    setRecordingSessionId(null);
    setAdvisorActive(false);
    setReviewRules({});
    setRecordingTabs([]);
    setEditingId(null);
    interact();
    setStatus("connecting");

    // Build WebSocket URL - works in dev (Vite proxy) and prod (same origin)
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/api/record-ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;
    let activePage = "";

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      ws.send(JSON.stringify({ type: "start", url: targetUrl }));
    };

    const fail = (message: string) => {
      if (wsRef.current !== ws) return;
      closeSession();
      interact();
      setStatus("error");
      setErrorMessage(message);
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      try {
        const data: ServerMessage = JSON.parse(event.data);
        if (data.type === "recording-error") {
          fail(
            data.reason === "navigation"
              ? "The cloud browser couldn’t open this page. Check the address and network access, then try again."
              : "The cloud browser couldn’t start. Try again or contact your workspace administrator.",
          );
        } else if (data.type === "frame") {
          drawFrame(data.data);
          frameChanged();
        } else if (data.type === "inspection") {
          receive(data);
        } else if (data.type === "contexts") {
          const active = data.tabs.find((tab) => tab.active);
          const next = JSON.stringify([active?.name, active?.url]);
          if (next !== activePage) clear();
          activePage = next;
          setRecordingTabs(data.tabs);
        } else if (data.type === "step") {
          // The initial navigation step arrives after the target has loaded.
          if (data.step.action === "navigate") setStatus("recording");
          // The server already mints a stable id for checkpoint mapping;
          // prefer it over a fresh UUID so saved steps align with the
          // rrweb checkpoint list.
          const stepId = data.step.id ?? crypto.randomUUID();
          setSteps((prev) => [...prev, { ...data.step, id: stepId }]);
        } else if (data.type === "recording-session") {
          setRecordingSessionId(data.sessionId);
          setAdvisorActive(data.selectorAdvisorActive === true);
          setReviewRules(data.reviewRules ?? {});
        }
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onerror = ws.onclose = () => fail("Lost the connection to the cloud browser.");
  }

  function stopRecording() {
    closeSession();
    interact();
    setStatus("stopped");
  }

  function discardSession() {
    closeSession();
    interact();
    setStatus("idle");
    setEditingId(null);
    setConfirmDiscard(false);
    setRecordingTabs([]);
    setAdvisorActive(false);
    setReviewRules({});
    setSteps([]);
    setRecordingSessionId(null);
    setFlowName("");
    setErrorMessage("");
  }

  async function saveFlow() {
    if (!canSave || !workspaceId) return;
    const name = flowName.trim();
    if (!name) {
      setErrorMessage("Enter a flow name to save");
      return;
    }
    if (steps.length === 0) {
      setErrorMessage("No steps recorded");
      return;
    }
    setSaving(true);
    setErrorMessage("");
    try {
      const res = await fetch("/api/flows", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify({
          name,
          projectId: creationProject, source: "cloud",
          steps: steps.map((s) => ({
            id: s.id ?? crypto.randomUUID(),
            action: s.action,
            selector: s.selector,
            value: s.value,
            tag_name: s.tag_name,
            text_content: s.text_content,
            timestamp: s.timestamp,
            url: s.url,
            source: s.source,
            browserContext: s.browserContext,
            executionContext: s.executionContext,
            sensitive: s.sensitive,
          })),
          // Hand the buffered rrweb event stream off to the new flow.
          // Server validates the sessionId is workspace-scoped before
          // attaching the FlowSnapshot row.
          recordingSessionId,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      await queryClient.invalidateQueries({ queryKey: ["flows"] });
      navigate({ to: "/dashboard/flows/$id", params: { id: data.id } });
    } catch (e) {
      setErrorMessage(e instanceof Error ? e.message : "Failed to save flow");
    } finally {
      setSaving(false);
    }
  }

  // Translate canvas coordinates → page coordinates (1280x720) for the remote browser
  function getRemoteCoords(clientX: number, clientY: number) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = viewport.width / rect.width;
    const scaleY = viewport.height / rect.height;
    return {
      x: Math.min(viewport.width - 1, Math.max(0, Math.round((clientX - rect.left) * scaleX))),
      y: Math.min(viewport.height - 1, Math.max(0, Math.round((clientY - rect.top) * scaleY))),
    };
  }

  function handleViewportClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!live || tools.inspecting) return;
    const { x, y } = getRemoteCoords(e.clientX, e.clientY);
    sendMessage({ type: "click", x, y });
    // Always pull keyboard focus back to the hidden textarea so typing works
    inputRef.current?.focus();
  }

  function handleInputKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (!live || tools.inspecting) return;
    // Tab commits a field in the remote browser. Shift+Tab returns to the recorder controls.
    if (e.key === "Tab" && e.shiftKey) return;
    // Single printable characters are handled via onBeforeInput/onChange
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      return;
    }
    // Don't forward bare modifier presses - they'd just add noise as standalone keydowns
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") {
      return;
    }
    // Suppress browser autorepeat for held keys - only send the initial press
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    sendMessage({ type: "keydown", key: e.key });
  }

  function handleInputBeforeInput(e: React.FormEvent<HTMLTextAreaElement>) {
    if (!live || tools.inspecting) return;
    const native = e.nativeEvent as InputEvent;
    e.preventDefault();
    if (native.data) {
      sendMessage({ type: "type", text: native.data });
    }
  }

  function handleViewportWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (!live) return;
    tools.scrolled();
    sendMessage({ type: "scroll", deltaX: e.deltaX, deltaY: e.deltaY });
  }

  const setup = status === "idle" || (status === "error" && steps.length === 0);
  const launching = status === "connecting";
  const canSave = editable && !launching && steps.length > 0 && !saving && !editingId && !confirmDiscard;
  const stepIndex = steps.findIndex((step) => step.id === tools.selection?.stepId);
  const editing = steps.find((step) => step.id === editingId);
  const pickedContext = tools.result?.executionContext;
  const canReplace =
    editing &&
    hasTarget(editing) &&
    !tools.selection?.stepId &&
    (editing.executionContext?.tab ?? "main") === (pickedContext?.tab ?? "main") &&
    JSON.stringify(editing.executionContext?.framePath ?? []) ===
      JSON.stringify(pickedContext?.framePath ?? []);
  // A suggestion is a draft. Never replace a different step's unsaved edits.
  const suggestedStep = canReplace ? editing : steps[stepIndex];
  const canReview =
    suggestedStep &&
    hasTarget(suggestedStep) &&
    !suggestedStep.sensitive &&
    (!editing || suggestedStep === editing);
  function reviewSuggestion(selector: string) {
    if (!canReview) return;
    if (!editing) {
      setEditingId(suggestedStep.id ?? null);
      setEditValue(suggestedStep.value ?? "");
    }
    updateSelector(suggestedStep, selector);
  }
  const currentPage = recordingTabs.find((tab) => tab.active)?.url;
  const statusText = launching
    ? "Connecting"
    : status === "error"
      ? "Disconnected"
      : !live
        ? "Stopped"
        : tools.inspecting
          ? "Inspecting"
          : "Recording";

  return (
    <div className="cloud-recorder">
      <header className="cr-top">
        <h1 className="font-display">Cloud Recorder</h1>
        {setup ? (
          <a href="/docs/flows#cloud-recorder" target="_blank" rel="noopener noreferrer" className="cr-guide">
            <Icon name="doc" /> Recording guide <Icon name="external" />
          </a>
        ) : (
          <>
            <div className="cr-state" data-state={statusText}>
              <span role="status">{statusText}</span>
              {!launching && <RecordingTime live={live} />}
              {live && advisorActive && (
                <span className="cr-advisor" title="Pin a selector to check it for warnings and suggestions">
                  <ToolIcon icon="target" size={15} />
                  Selector Advisor
                </span>
              )}
            </div>
            {launching ? (
              <button className="cr-button" onClick={discardSession}>
                Cancel
              </button>
            ) : live ? (
              <button className="cr-button cr-stop" disabled={saving} onClick={stopRecording}>
                <ToolIcon icon="stop" />
                Stop recording
              </button>
            ) : (
              <button
                className="cr-button"
                onClick={() => setConfirmDiscard(true)}
                disabled={saving || confirmDiscard}
              >
                <Icon name="refresh" />
                Start over
              </button>
            )}
          </>
        )}
      </header>
      {setup ? (
        <RecorderSetup
          editable={editable}
          manage={can(user?.activeWorkspace, "environments:manage")}
          workspaceId={workspaceId || ""}
          url={url}
          onChange={(value) => {
            setErrorMessage("");
            setUrl(value);
          }}
          onStart={startRecording}
          errorMessage={errorMessage}
        />
      ) : (
        <>
          {errorMessage && (
            <p className="cr-error cr-banner" role="alert">
              {errorMessage}{" "}
              {status === "error" && steps.length > 0 && "You can still edit and save the steps below."}
            </p>
          )}
          {confirmDiscard && (
            <div role="group" aria-label="Discard recording" className="cr-confirm">
              <strong>Discard this recording and all unsaved steps?</strong>
              <button className="cr-button" onClick={() => setConfirmDiscard(false)}>
                Cancel
              </button>
              <button className="cr-button cr-danger" onClick={discardSession}>
                Discard recording
              </button>
            </div>
          )}
          <div className="cr-studio">
            <section className="cr-browser" aria-label="Browser session">
              {live && recordingTabs.length > 0 && (
                <div role="tablist" aria-label="Recorded browser tabs" className="cr-tabs">
                  {recordingTabs.map((tab) => (
                    <div key={tab.name} data-active={tab.active}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tab.active}
                        title={tools.inspecting && !tab.active ? "Choose Interact to switch tabs" : tab.url}
                        disabled={tools.inspecting && !tab.active}
                        onClick={() => {
                          if (!tab.active) sendMessage({ type: "switch-tab", name: tab.name });
                        }}
                      >
                        <Icon name="browser" />
                        {tab.name}
                      </button>
                      {recordingTabs.length > 1 && (
                        <button
                          type="button"
                          aria-label={"Close recorded tab " + tab.name}
                          disabled={tools.inspecting}
                          onClick={() => sendMessage({ type: "close-tab", name: tab.name })}
                        >
                          <ToolIcon icon="close" size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="cr-toolbar">
                <div className="cr-address">
                  <ToolIcon icon="globe" size={16} />
                  <input
                    type="url"
                    aria-label="Recording URL"
                    placeholder="https://example.com"
                    value={currentPage && currentPage !== "about:blank" ? currentPage : url}
                    disabled
                  />
                </div>
                {live ? (
                  <ModeSwitch tools={tools} />
                ) : (
                  !launching && (
                    <span className="cr-last">
                      <Icon name="browser" />
                      Last frame
                    </span>
                  )
                )}
              </div>
              <div
                className={`cr-frame relative aspect-video scroll-mt-16 overflow-hidden ${tools.inspecting ? "touch-none cursor-crosshair select-none" : ""}`}
                onClick={handleViewportClick}
                onWheel={handleViewportWheel}
                onPointerDown={(e) => {
                  if (!tools.inspecting || !e.isPrimary || e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  tools.press(getRemoteCoords(e.clientX, e.clientY));
                }}
                onPointerMove={(e) => {
                  if (tools.inspecting && e.isPrimary) tools.move(getRemoteCoords(e.clientX, e.clientY));
                }}
                onPointerUp={(e) => {
                  if (tools.inspecting && e.isPrimary && e.currentTarget.hasPointerCapture(e.pointerId)) {
                    tools.release(getRemoteCoords(e.clientX, e.clientY));
                  }
                }}
                onPointerCancel={tools.cancelDrag}
                onPointerLeave={(e) => {
                  if (tools.inspecting && !e.currentTarget.hasPointerCapture(e.pointerId)) tools.cancelDrag();
                }}
              >
                <canvas
                  ref={canvasRef}
                  width={viewport.width}
                  height={viewport.height}
                  aria-label="Remote browser"
                  className="pointer-events-none block h-full w-full"
                />
                <textarea
                  ref={inputRef}
                  aria-label="Cloud browser keyboard input"
                  aria-description="Press Shift+Tab to return to the recorder controls."
                  disabled={!live || tools.inspecting}
                  value=""
                  onChange={() => {}}
                  onKeyDown={handleInputKeyDown}
                  onBeforeInput={handleInputBeforeInput}
                  spellCheck={false}
                  autoComplete="off"
                  className="cr-keyboard"
                />
                <TargetOverlay
                  result={tools.result}
                  step={stepIndex + 1}
                  range={tools.selection?.target.kind === "range"}
                />

                {launching && (
                  <div className="cr-loading" role="status">
                    <Icon name="refresh" />
                    Launching cloud browser…
                  </div>
                )}
              </div>
              {live ? (
                <SelectionBar
                  tools={tools}
                  step={stepIndex + 1}
                  onReviewSuggestion={canReview ? reviewSuggestion : undefined}
                  onChooseSelector={canReplace ? (selector) => updateSelector(editing, selector) : undefined}
                />
              ) : (
                <p className="cr-caption">
                  <ToolIcon icon="checklist" />
                  {launching
                    ? "Opening a fresh Chromium session."
                    : "Review your steps, then name and save the flow."}
                </p>
              )}
            </section>
            <aside className="cr-steps" aria-labelledby="cr-step-title">
              <RecordedSteps
                steps={steps}
                live={live}
                tools={tools}
                review={review}
                selectedIndex={stepIndex}
                beginEdit={beginEdit}
                editingId={editingId}
                deleteStep={deleteStep}
                updateSelector={updateSelector}
                editValue={editValue}
                editSelector={editSelector}
                setEditValue={setEditValue}
                saveEdit={saveEdit}
                cancelEdit={cancelEdit}
                pin={(step) => {
                  tools.pinStep(step);
                  canvasRef.current?.parentElement?.scrollIntoView({ block: "nearest" });
                }}
              />
              <form
                className="cr-save"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveFlow();
                }}
              >
<ProjectSelect value={creationProject} onChange={setCreationProject} />
                <label htmlFor="cr-flow-name">Flow name</label>
                <input
                  id="cr-flow-name"
                  type="text"
                  value={flowName}
                  onChange={(e) => setFlowName(e.target.value)}
                  placeholder="Flow name…"
                  maxLength={120}
                  disabled={!editable || launching || saving}
                  className="cr-field"
                />
                {editingId && <p className="cr-note">Save or cancel the step edit first.</p>}
                <button className="cr-button cr-primary" type="submit" disabled={!canSave || !flowName.trim()}>
                  <ToolIcon icon="save" />
                  {saving ? "Saving…" : "Save Flow"}
                </button>
              </form>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
