import { runOutsideMaintenance, updateMaintenanceActive } from "./update-maintenance";
import { CLOUD_CONTEXT_RECORDER_SCRIPT } from "../lib/browser-cloud/recorder";
import type { RecorderRules } from "../lib/addons";
import { activeRecorderAddons } from "./addons";
import type { InspectionMessage, InspectionRequest, InspectionResult } from "../lib/browser-cloud/inspection";
import { emptyInspection, inspectRecorder } from "./recorder-inspection";
import { browserFramePath } from "../lib/browser-cloud/context";
import { WebSocketServer, WebSocket } from "ws";
import { chromium, Browser, BrowserContext, Page, CDPSession } from "playwright";
import http from "http";
import { resolveSocketWorkspace } from "./middleware";
import { attachRrwebRecorder } from "./rrweb";
import {
  createRecordingSession,
  deleteRecordingSession,
  pushEvent,
  pushCheckpoint,
} from "./recording-sessions";

type ClientMessage =
  | { type: "start"; url: string }
  | { type: "stop" }
  | {type:"switch-tab"|"close-tab";name:string}
  | { type: "click"; x: number; y: number }
  | { type: "keydown"; key: string }
  | { type: "type"; text: string }
  | { type: "mousemove"; x: number; y: number }
  | { type: "scroll"; deltaX: number; deltaY: number }
  | { type: "resize"; width: number; height: number };

const VIEWPORT = { width: 1280, height: 720 };

export function attachCloudRecorder(server: http.Server) {
  console.log("Attaching Cloud Recorder WS to server...");
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on("upgrade", async (request, socket, head) => {
    if (!request.url?.startsWith("/api/record-ws")) return;
    if (await updateMaintenanceActive()) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    const workspace = await resolveSocketWorkspace(request.headers.cookie);
    if (!workspace) {
      // Reject before the upgrade handshake so unauthenticated clients
      // don't end up with a half-open WS that immediately closes.
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!workspace.permissions.includes("flows:write")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      // Stash the resolved workspace on the socket for the connection
      // handler to read. Avoids a second cookie parse per connection.
      (ws as WebSocket & { __testimprintWorkspaceId?: string }).__testimprintWorkspaceId =
        workspace.workspaceId;
      wss.emit("connection", ws, request);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const stashedWs = ws as WebSocket & { __testimprintWorkspaceId?: string };
    if (!stashedWs.__testimprintWorkspaceId) {
      ws.close();
      return;
    }
    const workspaceId: string = stashedWs.__testimprintWorkspaceId;
    console.log(`Cloud Recorder WS connected (workspace ${workspaceId.slice(-8)})`);

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    let page: Page | null = null;
    let cdp: CDPSession | null = null;
    let recordingTabControl: {switch:(name:string)=>Promise<void>;close:(name:string)=>Promise<void>}|undefined;
    let recordingSession: ReturnType<typeof createRecordingSession> | null = null;
    let starting: "launch" | "navigation" | null = null;
    let stepCounter = 0;
    let activeTab = "main";
    let pendingInspection: InspectionRequest | undefined;
    let recorderRules: RecorderRules | undefined;
    let inspecting = false;
    /** Wrap a step with a checkpoint write + a synthesized id if missing. */
    const recordCheckpoint = (step: { id?: string; [k: string]: unknown }): { id: string; [k: string]: unknown } => {
      const stepWithId = {
        ...step,
        id: (step.id as string | undefined) ?? `cloud_${stepCounter}_${Date.now().toString(36)}`,
      };
      if (recordingSession) {
        pushCheckpoint(recordingSession.id, {
          stepId: stepWithId.id,
          stepIndex: stepCounter,
          eventOffset: recordingSession.events.length,
        });
      }
      stepCounter += 1;
      return stepWithId;
    };

    const cleanup = async () => {
      // A failed or interrupted start has nothing to save. Successful sessions
      // stay in the store until the client claims them or the TTL expires.
      if (starting && recordingSession) deleteRecordingSession(recordingSession.id);
      recordingSession = null;
      pendingInspection = undefined;
      recorderRules = undefined;
      recordingTabControl = undefined;
      // Both the socket and a rejected startup can request cleanup.
      const closing = { cdp, context, browser };
      browser = null;
      context = null;
      page = null;
      cdp = null;
      await closing.cdp?.detach().catch(() => {});
      await closing.context?.close().catch(() => {});
      await closing.browser?.close().catch(() => {});
    };

    // Serialize message handling so a click finishes focusing before keystrokes are processed.
    let queue: Promise<void> = Promise.resolve();

    // Keep at most one read in flight and one latest hover. A slow or hung
    // browser evaluation cannot block user input or build an unbounded queue.
    async function inspectLatest() {
      if (inspecting) return;
      inspecting = true;
      try {
        while (pendingInspection && ws.readyState === WebSocket.OPEN) {
          await queue;
          if (!pendingInspection) break;
          const { requestId, target } = pendingInspection;
          pendingInspection = undefined;
          const current = page;
          let sent = false;
          const reply = (result: InspectionResult) => {
            if (sent || ws.readyState !== WebSocket.OPEN || current !== page) return;
            sent = true;
            const response: InspectionMessage = { type: "inspection", requestId, result };
            ws.send(JSON.stringify(response));
          };
          const unavailable = () => reply(emptyInspection("unavailable"));
          const timer = setTimeout(unavailable, 1500);
          try {
            if (current) reply(await inspectRecorder(current, activeTab, target, recorderRules));
            else unavailable();
          } catch { unavailable(); }
          finally { clearTimeout(timer); }
          await new Promise(resolve => setTimeout(resolve, 32));
        }
      } finally { inspecting = false; }
    }

    ws.on("message", (data) => {
      const raw = data.toString();
      let msg: ClientMessage | InspectionRequest;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "inspect") {
        if (!Number.isSafeInteger(msg.requestId) || raw.length > 32_768) return;
        pendingInspection = msg;
        void inspectLatest();
        return;
      }
      queue = queue.then(() => handleMessage(msg)).catch(() => {});
    });

    async function handleMessage(msg: ClientMessage) {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        if (msg.type === "start") {
          await cleanup();
          if (ws.readyState !== WebSocket.OPEN) return;
          starting = "launch";

          const target=new URL(msg.url);if(!["http:","https:"].includes(target.protocol)||target.username||target.password)throw new Error("Recording targets require HTTP(S) without embedded credentials.");
          browser = await runOutsideMaintenance(() => chromium.launch({ headless: true })) ?? null;
          if (!browser) return ws.close(1013, "Appliance maintenance");
          console.log("[recorder] started browser session");
          // The socket may have closed before the new browser was assigned.
          if (ws.readyState !== WebSocket.OPEN) return cleanup();
          context = await browser.newContext({
            viewport: VIEWPORT,
            deviceScaleFactor: 1,
          });
          page = await context.newPage();

          // Establish a fresh recording session for the rrweb buffer + step
          // checkpoints. The session id flows back to the client so it can
          // pass it to /api/flows on save.
          stepCounter = 0;
          const session = createRecordingSession(workspaceId, VIEWPORT);
          recordingSession = session;
          // Snapshot the authenticated workspace's rules for this recording.
          // Optional advice must never prevent a standard session from starting.
          const addons = await activeRecorderAddons(workspaceId).catch(() => undefined);
          recorderRules = addons?.recorderRules;

          await attachRrwebRecorder(page, (event) => {
            pushEvent(session.id, event);
          });

          // Tell the client we're capturing replay so it can show the
          // "recording session capture" indicator + remember the sessionId.
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "recording-session",
              sessionId: recordingSession.id,
              selectorAdvisorActive: !!recorderRules,
              reviewRules: addons?.reviewRules ?? {},
            }));
          }

          const pageNames=new Map<import("playwright").Page,string>([[page,"main"]]);let tabSequence=0;let events=Promise.resolve();
          let previousTabs = "";
          const sendTabs = () => {
            if (ws.readyState !== WebSocket.OPEN || recordingSession !== session) return;
            const tabs = [...pageNames].filter(([candidate]) => !candidate.isClosed())
              .map(([candidate, name]) => ({ name, active: candidate === page, url: candidate.url() }));
            const payload = JSON.stringify({ type: "contexts", tabs });
            if (payload !== previousTabs) ws.send(payload);
            previousTabs = payload;
          };
          const startScreen=async(selected:import("playwright").Page)=>{if(cdp){await cdp.send("Page.stopScreencast").catch(()=>undefined);await cdp.detach().catch(()=>undefined);}page=selected;activeTab=pageNames.get(selected) || "main";const capture=await context!.newCDPSession(selected);cdp=capture;capture.on("Page.screencastFrame",payload=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:"frame",data:payload.data,metadata:payload.metadata,sessionId:payload.sessionId}));void capture.send("Page.screencastFrameAck",{sessionId:payload.sessionId}).catch(()=>undefined);});await capture.send("Page.startScreencast",{format:"jpeg",quality:60,everyNthFrame:1});sendTabs();};
          const publish=(step:Record<string,unknown>)=>{const captured=recordCheckpoint(step);if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:"step",step:captured}));};
          await context.addInitScript(CLOUD_CONTEXT_RECORDER_SCRIPT);
          await context.exposeBinding('__testimprint_send_step',(source,step)=>{events=events.then(async()=>{const tab=pageNames.get(source.page)||"main";const framePath=await browserFramePath(source.frame);publish({...step,executionContext:{tab,framePath}});}).catch(()=>undefined);return events;});
          // Reinforce injection after each document commit: page-level replay scripts
          // and dynamically attached frames can initialize in either order.
          const watchFrames = (target: Page) => {
            target.on("framenavigated", frame => {
              if (frame === target.mainFrame()) sendTabs();
              void frame.evaluate(CLOUD_CONTEXT_RECORDER_SCRIPT).catch(() => undefined);
            });
          };
          watchFrames(page);
          context.on("page",opened=>{const name="tab-"+(++tabSequence);pageNames.set(opened,name);watchFrames(opened);events=events.then(async()=>{await startScreen(opened);opened.on("close",()=>{if(page===opened){const remaining=[...pageNames.keys()].find(candidate=>!candidate.isClosed());if(remaining)void startScreen(remaining).catch(()=>undefined);}sendTabs();});}).catch(()=>undefined);});
          // Recorder commands select already-known tabs; they never create an untracked page.
          recordingTabControl={switch:async(name:string)=>{const selected=[...pageNames.entries()].find(([,value])=>value===name)?.[0];if(!selected||selected.isClosed())throw new Error("Recorded tab is unavailable.");publish({action:"browserContext",browserContext:{command:"switchTab",name},selector:"",tag_name:"",timestamp:Date.now(),url:selected.url(),source:"cloud"});await startScreen(selected);},close:async(name:string)=>{const selected=[...pageNames.entries()].find(([,value])=>value===name)?.[0];if(!selected||selected.isClosed()||[...pageNames.keys()].filter(candidate=>!candidate.isClosed()).length<2)throw new Error("The last recorded tab cannot be closed.");publish({action:"browserContext",browserContext:{command:"closeTab",name},selector:"",tag_name:"",timestamp:Date.now(),url:selected.url(),source:"cloud"});await selected.close();sendTabs();}};
          await startScreen(page);

          starting = "navigation";
          await page.goto(msg.url, { waitUntil: "domcontentloaded" });

          if (ws.readyState === WebSocket.OPEN) {
            const navStep = recordCheckpoint({
              action: 'navigate',
              selector: 'body',
              value: msg.url,
              tag_name: 'body',
              timestamp: Date.now(),
              url: msg.url,
              source: 'cloud',
            });
            ws.send(JSON.stringify({ type: 'step', step: navStep }));
            starting = null;
          }
        } else if (msg.type === "switch-tab" && recordingTabControl) { await recordingTabControl.switch(String(msg.name||""));
        } else if (msg.type === "close-tab" && recordingTabControl) { await recordingTabControl.close(String(msg.name||""));
        } else if (msg.type === "stop") {
          await cleanup();
          ws.close();
        } else if (page) {
          // Handle interactions
          if (msg.type === "mousemove") {
            await page.mouse.move(msg.x, msg.y);
          } else if (msg.type === "click") {
            console.log(`[recorder] click @ (${msg.x}, ${msg.y})`);
            await page.mouse.click(msg.x, msg.y);
          } else if (msg.type === "type") {
            console.log("[recorder] text input received");
            await page.keyboard.type(msg.text);
          } else if (msg.type === "keydown") {
            console.log(`[recorder] keydown "${msg.key}"`);
            await page.keyboard.press(msg.key);
            // Only record an explicit step for keys that are meaningful flow actions on their own.
            // Other keys are captured by the page's injected change/click listeners when they cause real changes.
            if (msg.key === "Enter") {
              if (ws.readyState === WebSocket.OPEN) {
                const enterStep = recordCheckpoint({
                  action: 'keypress',
                  selector: '',
                  value: msg.key,
                  tag_name: 'body',
                  timestamp: Date.now(),
                  url: page.url(),
                  source: 'cloud',
                });
                ws.send(JSON.stringify({ type: 'step', step: enterStep }));
              }
            }
          } else if (msg.type === "scroll") {
            await page.mouse.wheel(msg.deltaX, msg.deltaY);
          } else if (msg.type === "resize") {
             await page.setViewportSize({ width: msg.width, height: msg.height });
          }
        }
      } catch (e) {
        if (msg.type === "start") {
          // Playwright exceptions can include the full target and query string.
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "recording-error", reason: starting ?? "launch" }));
            ws.close();
          }
          await cleanup();
          return;
        }
        console.error("WS Message Error:", e);
      }
    }

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });
}
