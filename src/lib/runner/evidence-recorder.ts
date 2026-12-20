import type { BrowserContext, Page, Request, Response, ConsoleMessage, Frame } from "playwright";
import { evidenceUrl, redactSnapshotText, type EvidenceAttachment, type ExecutionEvent, type StepSnapshot } from "../snapshots";
import { productMaskSelector } from "../product-mask";
import type { FlowStep } from "./types";

// A source string prevents transpiler helpers from leaking into the page realm.
const CAPTURE_DOCUMENT = String.raw`(options) => {
  const secrets = options.secrets.filter(Boolean).sort((a,b)=>b.length-a.length);
  const mask = (input) => {
    let value = String(input || '');
    for(const secret of secrets) value = value.split(secret).join('[REDACTED]');
    return value.replace(/((?:password|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|secret|token|credential|session(?:[_-]?(?:id|token|key))?)\s*[=:]\s*["']?)(?:Bearer\s+|Basic\s+)?[^\s<>"',}]+/gi,'$1[REDACTED]');
  };
  const nodes=[],targets=[],warnings=[]; let truncated=false,characters=0;
  const styles='display visibility position top right bottom left z-index box-sizing width height min-width max-width min-height max-height margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left border-top border-right border-bottom border-left border-radius background-color color font-family font-size font-weight font-style line-height letter-spacing text-align text-decoration text-transform white-space word-break overflow overflow-x overflow-y opacity transform transform-origin flex flex-direction flex-wrap flex-grow flex-shrink align-items align-content justify-content gap row-gap column-gap grid-template-columns grid-template-rows grid-column grid-row vertical-align float clear list-style-type object-fit'.split(' ');
  const allowed='id class role title alt type placeholder name checked selected disabled multiple readonly open colspan rowspan tabindex aria-label aria-labelledby aria-describedby aria-hidden aria-expanded aria-checked aria-selected aria-disabled aria-live data-testid data-test data-cy viewBox d fill stroke stroke-width cx cy r x y x1 x2 y1 y2 width height points rx ry offset stop-color opacity'.split(' ');
  const omitted=new Set(['script','style','link','meta','base','noscript','object','embed','iframe','audio','video','source','track']);
  let matched=[]; try { if(options.selector) matched=Array.from(document.querySelectorAll(options.selector)).slice(0,20); } catch {}
  const privateNodes=new Set(); for(const selector of options.privateSelectors||[])try{for(const element of document.querySelectorAll(selector))privateNodes.add(element);}catch{}
  const selectorFor=(element,path)=>{
    if(element.id && document.querySelectorAll('#'+CSS.escape(element.id)).length===1) return '#'+CSS.escape(element.id);
    for(const name of ['data-testid','data-test','data-cy']) { const value=element.getAttribute(name); if(value) { const selector='['+name+'="'+CSS.escape(value)+'"]'; if(document.querySelectorAll(selector).length===1) return selector; } }
    return path;
  };
  const walk=(element,parentId,path,inheritedPrivate,depth)=>{
    if(nodes.length>=3000||characters>900000||depth>70){truncated=true;return null;}
    const tag=element.tagName.toLowerCase(); if(omitted.has(tag)){if(tag==='iframe')warnings.push('Embedded frame content is omitted; the screenshot retains its visual context.');return null;}
    const id='d'+nodes.length;
    const privateElement=inheritedPrivate || privateNodes.has(element) || element.matches('[data-private],[data-sensitive],input[type="password"],input[type="hidden"],[autocomplete="cc-number"],[autocomplete="cc-csc"],[autocomplete="current-password"],[autocomplete="new-password"]') || /password|secret|token|authorization|credit.?card|social.?security/i.test(element.getAttribute('name')||'');
    const attrs={},style={};
    for(const name of allowed){ const value=element.getAttribute(name); if(value!==null) attrs[name.toLowerCase()]=mask(privateElement && ['title','aria-label','alt','placeholder'].includes(name)?'[REDACTED]':value).slice(0,2000); }
    if('value' in element && ['input','textarea','select'].includes(tag)) attrs.value=privateElement?'[REDACTED]':mask(element.value).slice(0,2000);
    if('checked' in element && element.checked) attrs.checked='checked';
    if('selected' in element && element.selected) attrs.selected='selected';
    const computed=getComputedStyle(element);
    for(const name of styles){ const value=computed.getPropertyValue(name); if(value && value.length<=500 && !/url\s*\(|expression|@import|image-set|javascript:|[<>]/i.test(value))style[name]=value; }
    characters+=JSON.stringify(style).length+JSON.stringify(attrs).length+path.length;
    const box=element.getBoundingClientRect();
    const node={id,parentId,tag,attrs,style,children:[],rect:{x:box.x,y:box.y,width:box.width,height:box.height},selector:mask(selectorFor(element,path)),text:''};
    nodes.push(node); if(matched.includes(element))targets.push(id);
    if(privateElement){node.children=['[REDACTED]'];node.text='[REDACTED]';return id;}
    let directText=''; const counts={};
    for(const child of element.childNodes){
      if(child.nodeType===Node.TEXT_NODE){const text=mask(child.textContent).slice(0,4000);characters+=text.length;node.children.push(text);directText+=text;}
      else if(child.nodeType===Node.ELEMENT_NODE){const childTag=child.tagName.toLowerCase();counts[childTag]=(counts[childTag]||0)+1;const childId=walk(child,id,path+' > '+childTag+':nth-of-type('+counts[childTag]+')',false,depth+1);if(childId)node.children.push({ref:childId});}
    }
    if(element.shadowRoot)warnings.push('Open shadow DOM is represented by its host; inspect the screenshot for shadow content.');
    node.text=(attrs.value!==undefined?attrs.value:directText.trim()).slice(0,2000);
    return id;
  };
  const rootId=walk(document.documentElement,undefined,'html',false,0);
  let url='';try{const source=new URL(location.href);url=['http:','https:'].includes(source.protocol)?source.origin+source.pathname:source.protocol;}catch{}
  return {schemaVersion:1,kind:'dom',phase:options.phase,stepIndex:options.stepIndex,stepId:options.stepId,elapsedMs:options.elapsedMs,capturedAt:new Date().toISOString(),url:mask(url),title:mask(document.title).slice(0,300),viewport:{width:innerWidth,height:innerHeight},scroll:{x:scrollX,y:scrollY},rootId,nodes,targetNodeIds:targets,truncated,warnings:[...new Set(warnings)].slice(0,10)};
}`;

export async function capturePageSnapshot(page: Page | Frame, options: { stepIndex: number; stepId: string; phase: "before" | "after"; elapsedMs: number; secrets: string[]; selector?: string; privateSelectors?: string[] }): Promise<StepSnapshot> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      page.evaluate(`(${CAPTURE_DOCUMENT})(${JSON.stringify({ ...options, privateSelectors: [productMaskSelector(), ...(options.privateSelectors ?? [])] })})`) as Promise<StepSnapshot>,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Snapshot capture exceeded five seconds.")), 5000); }),
    ]);
  } finally { if (timeout) clearTimeout(timeout); }
}

export function createBrowserEvidenceRecorder(context: BrowserContext | undefined, options: { emit: (evidence: EvidenceAttachment) => Promise<void>; secrets: () => string[]; startedAt?: number; sensitiveSelectors?: () => string[]; scope?: (page:Page)=>Promise<Page|Frame> }) {
  const start = options.startedAt ?? Date.now();
  let current: { stepIndex: number; stepId: string } | undefined, sequence = 0, count = 0, snapshotCount = 0, bytes = 0, stopped = false;
  let events: ExecutionEvent[] = [];
  const disposers: Array<() => void> = [];
  const requests = new WeakMap<Request, { at: number; step?: typeof current }>();
  const privateSelectors = new Set<string>();
  const clean = (value: string) => redactSnapshotText(value, options.secrets()).slice(0, 2500);
  const add = (kind: ExecutionEvent["kind"], message: string, level: ExecutionEvent["level"] = "info", data?: ExecutionEvent["data"], step = current, phase?: "before" | "after") => {
    if (stopped || count >= 3000) return;
    if (count === 2999) { kind = "capture"; message = "Event capture limit reached; later events were omitted."; level = "warning"; data = undefined; }
    count++;
    events.push({ id: `${start}-${sequence++}`, elapsedMs: Math.max(0, Date.now() - start), timestamp: new Date().toISOString(), kind, message: clean(message), level, ...step, ...(phase ? { phase } : {}), ...(data ? { data } : {}) });
  };
  const onConsole = (message: ConsoleMessage) => add("console", message.text(), ["error", "assert"].includes(message.type()) ? "error" : message.type() === "warning" ? "warning" : "info", { type: message.type() });
  const onRequest = (request: Request) => requests.set(request, { at: Date.now(), step: current ? { ...current } : undefined });
  const onResponse = (response: Response) => {
    const request = response.request(); const captured = requests.get(request);
    add("request", `${request.method()} ${evidenceUrl(request.url())}`, response.status() >= 400 ? "error" : "info", { method: request.method(), url: clean(evidenceUrl(request.url())), status: response.status(), durationMs: Math.max(0, Date.now() - (captured?.at ?? Date.now())), resourceType: request.resourceType() }, captured?.step);
  };
  const onRequestFailed = (request: Request) => { const captured = requests.get(request); add("request", `${request.method()} ${evidenceUrl(request.url())} failed`, "error", { method: request.method(), url: clean(evidenceUrl(request.url())), error: clean(request.failure()?.errorText || "Request failed"), durationMs: Math.max(0, Date.now() - (captured?.at ?? Date.now())) }, captured?.step); };
  const watchPage = (page: Page) => {
    const onError = (error: Error) => add("error", error.message, "error");
    const onCrash = () => add("error", "Browser page crashed.", "error");
    const onNavigate = (frame: Frame) => { if (frame === page.mainFrame()) add("navigation", evidenceUrl(frame.url())); };
    page.on("pageerror", onError); page.on("crash", onCrash); page.on("framenavigated", onNavigate);
    disposers.push(() => { page.off("pageerror", onError); page.off("crash", onCrash); page.off("framenavigated", onNavigate); });
  };
  context?.on("console", onConsole); context?.on("request", onRequest); context?.on("response", onResponse); context?.on("requestfailed", onRequestFailed); context?.on("page", watchPage);
  for (const page of context?.pages() || []) watchPage(page);
  disposers.push(() => { context?.off("console", onConsole); context?.off("request", onRequest); context?.off("response", onResponse); context?.off("requestfailed", onRequestFailed); context?.off("page", watchPage); });

  const emit = async (attachment: EvidenceAttachment) => {
    const size = Buffer.byteLength(attachment.data);
    if (size > 2 * 1024 * 1024 || bytes + size > 256 * 1024 * 1024) throw new Error("The snapshot and timeline capture budget was reached.");
    await options.emit(attachment); bytes += size;
  };
  const flush = async () => {
    if (!events.length) return;
    const batch = events; events = [];
    try {
      const safe = batch.map((event) => ({ ...event, message: redactSnapshotText(event.message, options.secrets()), ...(event.data ? { data: Object.fromEntries(Object.entries(event.data).map(([key, value]) => [key, typeof value === "string" && !["action", "status", "method", "resourceType"].includes(key) ? redactSnapshotText(value, options.secrets()) : value])) } : {}) }));
      await emit({ category: "execution-events", mimeType: "application/json", fileName: `events-${sequence}.json`, data: JSON.stringify({ schemaVersion: 1, startedAt: new Date(start).toISOString(), events: safe }), encoding: "utf8", redacted: true, metadata: { elapsedMs: batch[0]?.elapsedMs, endElapsedMs: batch.at(-1)?.elapsedMs, eventCount: batch.length } });
    } catch (error) { add("capture", error instanceof Error ? error.message : "Timeline persistence failed.", "warning"); }
  };
  const snapshot = async (page: Page | undefined, step: FlowStep, stepIndex: number, phase: "before" | "after") => {
    if (!page || step.action === "api") return;
    if (snapshotCount >= 250) { if (snapshotCount++ === 250) add("capture", "Snapshot count limit reached; later steps retain their execution events.", "warning"); return; }
    snapshotCount++;
    try {
      const value = await capturePageSnapshot(options.scope ? await options.scope(page) : page, { stepIndex, stepId: step.id, phase, elapsedMs: Math.max(0, Date.now() - start), secrets: options.secrets(), selector: step.selector || step.mobile?.selector?.value, privateSelectors: [...privateSelectors, ...(options.sensitiveSelectors?.() || [])] });
      await emit({ category: "dom-snapshot", mimeType: "application/json", fileName: `step-${stepIndex}-${phase}.json`, data: JSON.stringify(value), encoding: "utf8", redacted: true, stepIndex, stepId: step.id, metadata: { phase, elapsedMs: value.elapsedMs, capturedAt: value.capturedAt, kind: value.kind, nodeCount: value.nodes.length, truncated: value.truncated } });
    } catch (error) { add("capture", `Step ${stepIndex + 1} ${phase}: ${error instanceof Error ? error.message : "snapshot unavailable"}`, "warning"); }
  };
  return {
    add,
    async beforeStep(page: Page | undefined, step: FlowStep, stepIndex: number) { current = { stepIndex, stepId: step.id }; const selector = step.selector || step.mobile?.selector?.value; if (selector && (step.sensitive || step.mobile?.secret || options.secrets().some((secret) => secret && (step.value || step.mobile?.value || "").includes(secret)))) privateSelectors.add(selector); add("step", `${step.action} started`, "info", { action: step.action }, current, "before"); await snapshot(page, step, stepIndex, "before"); },
    async afterStep(page: Page | undefined, step: FlowStep, stepIndex: number, status: string, apiResult?: unknown) { current = { stepIndex, stepId: step.id }; await snapshot(page, step, stepIndex, "after"); add(step.action === "api" ? "api" : "step", `${step.action} ${status}`, ["failed", "error"].includes(status) ? "error" : "info", { action: step.action, status, ...(apiResult && typeof apiResult === "object" && "status" in apiResult ? { httpStatus: Number(apiResult.status) || 0 } : {}) }, current, "after"); await flush(); },
    flush,
    async stop() { await flush(); stopped = true; for (const dispose of disposers) dispose(); },
  };
}
