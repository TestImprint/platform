import { normalizeAssertion, validateAssertion } from "../runner/assertions";
import {validateMobileStep} from "../mobile/validation";
import {validateAdvancedStep, advancedChildren, type RunnerLabResources} from "../runner/advanced-types";
import {validateNetworkMocks,type NetworkMock} from "../runner/advanced-network";
import {validateBrowserContextStep} from "../browser-cloud/context";
import {createHash} from "node:crypto";
import type { FlowStep } from "../runner/types";
import { isSoapRequest, isXmlBody } from "../soap";
import { platformChecksForPolicy } from "./platform-checks";
import { AUTOMATION_TARGETS, type AutomationGenerationInput, type CapabilityIssue, type PreparedProject } from "./types";

const hasControl = (value: string) => Array.from(value).some((character) => character.charCodeAt(0) < 32);
const sensitiveKey = /password|passwd|secret|token|authorization|cookie|credential|api[-_]?key|signature|session|csrf|jwt|^(sig|key)$/i;
const templates = /\{\{\s*([\w.-]+)\s*\}\}/g;
export function stableCodeId(value: string): string { let hash = 0xcbf29ce484222325n; for (const byte of new TextEncoder().encode(value)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n); return hash.toString(16).padStart(16, "0"); }
function references(value: unknown): string[] { if (typeof value === "string") return [...value.matchAll(templates)].map((match) => match[1]); if (Array.isArray(value)) return value.flatMap(references); if (value && typeof value === "object") return Object.values(value).flatMap(references); return []; }
function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function boundedSchema(schema: unknown, depth = 0, state = { count: 0 }, root = schema, refs: string[] = []): boolean {
  if (depth > 14 || ++state.count > 1500) return false; if (!schema || typeof schema !== "object") return true;
  for (const [key, value] of Object.entries(schema)) {
    if (["pattern", "patternProperties", "$async", "$dynamicRef", "unevaluatedProperties"].includes(key)) return false;
    if (key === "$ref") { if (typeof value !== "string" || !value.startsWith("#/") || refs.includes(value)) return false; let target: unknown = root; for (const part of value.slice(2).split("/")) { const name = part.replaceAll("~1", "/").replaceAll("~0", "~"); if (["__proto__", "prototype", "constructor"].includes(name) || !target || typeof target !== "object" || !Object.hasOwn(target, name)) return false; target = object(target)[name]; } if (!boundedSchema(target, depth + 1, state, root, [...refs, value])) return false; }
    else if (!boundedSchema(value, depth + 1, state, root, refs)) return false;
  }
  return true;
}
export function prepareAutomationProject(input: AutomationGenerationInput): PreparedProject {
  const issues: CapabilityIssue[] = [], warnings: string[] = []; const issue = (code: string, message: string, index?: number) => issues.push({ code, message, ...(index === undefined ? {} : { stepIndex: index, stepId: input.definition?.steps?.[index]?.id }) });
  if (!AUTOMATION_TARGETS.includes(input.target)) issue("INVALID_TARGET", "Choose a supported automation target.");
  const definition = input.definition; if (!definition || definition.schemaVersion !== 1 || !definition.flow?.id || !/^[a-f0-9]{64}$/i.test(definition.flow.definitionHash || "") || !Array.isArray(definition.steps) || !definition.steps.length || definition.steps.length > 500) issue("INVALID_DEFINITION", "Use a frozen v1 definition with its original hash and one to500 expanded steps.");
  const flow = definition?.flow || { id: "invalid", name: "Invalid flow", definitionHash: "" }; const rawSteps = Array.isArray(definition?.steps) ? definition.steps : [];
  if (flow.id.length > 200 || hasControl(flow.id) || flow.name?.length > 1000) issue("INVALID_METADATA", "Flow metadata exceeds its supported bounds.");
  if (JSON.stringify(rawSteps).length > 2 * 1024 * 1024) issue("DEFINITION_TOO_LARGE", "Expanded steps exceed the2MB export limit.");
  const browser = input.options?.browser || "chromium"; if (!["chromium", "firefox", "webkit"].includes(browser)) issue("INVALID_BROWSER", "Choose Chromium, Firefox or WebKit.");
  if (input.options?.buildTool && (input.target !== "playwright-java-junit" || !["maven", "gradle"].includes(input.options.buildTool))) issue("INVALID_BUILD_TOOL", "Choose Maven or Gradle.");
  if (input.options?.generationId && (input.options.generationId.length > 200 || hasControl(input.options.generationId))) issue("INVALID_GENERATION_ID", "Generation identifier is invalid.");
  if (definition?.networkMocks?.length && input.target!=="playwright-ts") issue("NETWORK_MOCKS", "This target does not export network mock semantics; use Playwright TypeScript.");
  if (definition?.runnerLab && Object.keys(object(definition.runnerLab)).length && input.target!=="playwright-ts") issue("RUNNER_RESOURCES", "This target does not export frozen file fixtures; use Playwright TypeScript.");
  const platformChecks = platformChecksForPolicy(object(definition?.qualityPolicy));
  if (input.options?.includePlatformPolicies === false) {
    const omission = platformChecks.length ? "The external project omits the active platform checks. " : "";
    warnings.push(omission + "Imported results remain subject to the original frozen platform policy and cannot approve required checks.");
  } else if (platformChecks.length) {
    issue("PLATFORM_POLICIES", `This project cannot reproduce ${platformChecks.map(check => check.label).join(", ")}. Choose action-only export to omit these checks.`);
  }
  const profile = object(input.deviceProfile); const allowedProfile = new Set(["viewport", "deviceScaleFactor", "isMobile", "hasTouch", "userAgent", "locale", "timezoneId", "colorScheme", "reducedMotion"]);
  if (Object.keys(profile).some((key) => !allowedProfile.has(key))) issue("DEVICE_PROFILE", "The device profile contains unsupported execution context settings.");
  const viewport = object(profile.viewport); if (Object.keys(viewport).length && (!Number.isInteger(viewport.width) || !Number.isInteger(viewport.height) || Number(viewport.width) < 240 || Number(viewport.width) > 3840 || Number(viewport.height) < 240 || Number(viewport.height) > 2160)) issue("DEVICE_PROFILE", "Use a viewport between240×240 and3840×2160.");
  for (const key of ["locale", "timezoneId", "userAgent"]) if (profile[key] !== undefined && (typeof profile[key] !== "string" || String(profile[key]).length > 500 || hasControl(String(profile[key])))) issue("DEVICE_PROFILE", "Browser locale/timezone/user-agent settings must be bounded strings.");
  for (const key of ["isMobile", "hasTouch"]) if (profile[key] !== undefined && typeof profile[key] !== "boolean") issue("DEVICE_PROFILE", "Mobile/touch profile settings must be boolean.");
  if (profile.deviceScaleFactor !== undefined && (typeof profile.deviceScaleFactor !== "number" || profile.deviceScaleFactor < 0.5 || profile.deviceScaleFactor > 4)) issue("DEVICE_PROFILE", "Device scale must be between0.5 and4.");
  if (profile.colorScheme !== undefined && !["dark", "light", "no-preference"].includes(String(profile.colorScheme)) || profile.reducedMotion !== undefined && !["reduce", "no-preference"].includes(String(profile.reducedMotion))) issue("DEVICE_PROFILE", "Unsupported color/reduced-motion profile setting.");
  if (browser === "firefox" && profile.isMobile === true) issue("DEVICE_PROFILE", "Firefox cannot reproduce Playwright mobile emulation.");
  if (input.target.startsWith("pest") && (profile.isMobile === true || profile.hasTouch === true || profile.deviceScaleFactor !== undefined && profile.deviceScaleFactor !== 1 || profile.reducedMotion && profile.reducedMotion !== "no-preference" || profile.colorScheme === "no-preference")) issue("DEVICE_PROFILE", "Pest export cannot reproduce custom mobile/touch/pixel-scale/reduced-motion/no-preference settings.");
  const bindings: PreparedProject["bindings"] = Object.create(null); const usedEnvironment = new Set<string>(); const environment = new Map((input.environment?.variables || []).map((entry) => [entry.key, entry]));
  const bind = (key: string, secret = false) => { if (!bindings[key]) { let name = /^[A-Z_][A-Z0-9_]*$/.test(key) && key.length <= 120 && !["TESTIMPRINT_API_KEY", "TESTIMPRINT_API_URL", "TESTIMPRINT_REPORT_ID", "TESTIMPRINT_MAVEN", "TESTIMPRINT_GRADLE", "TESTIMPRINT_PHP"].includes(key) ? key : `TESTIMPRINT_VAR_${key.replace(/[^a-z0-9]/gi, "_").toUpperCase().slice(0, 60)}_${stableCodeId(key)}`; while (usedEnvironment.has(name)) name += "_2"; usedEnvironment.add(name); bindings[key] = { environmentName: name, secret: secret || environment.get(key)?.isSecret === true, required: false }; } else if (secret) bindings[key].secret = true; return key; };
  const placeholder = (step: FlowStep, field: string) => { const key = `TESTIMPRINT_SECRET_${stableCodeId(`${step.id}:${field}`).toUpperCase()}`; bind(key, true); return `{{${key}}}`; };
  const protect = (value: string, step: FlowStep, field: string) => { const refs = references(value); if (refs.length && /^(?:[A-Za-z-]+\s+)?\{\{\s*[\w.-]+\s*\}\}$/.test(value.trim())) { refs.forEach((key) => bind(key, true)); return value; } return value ? placeholder(step, field) : value; };
  const protectUrl = (value: string, step: FlowStep, field: string) => value.replace(/([?&#]([^=&#]+)=)([^&#]*)/g, (whole, prefix: string, key: string, content: string) => sensitiveKey.test(key) ? prefix + protect(content, step, `${field}.${key}`) : whole);
  const seen = new Set<string>();
  const prepare = (raw:FlowStep, index:number,depth=0):FlowStep => {
    if(depth>8||seen.size>1000){issue("ADVANCED_LIMIT","Nested export definitions exceed the supported bounds.",index);return {id:"invalid-depth",action:"invalid",selector:"",value:"",tag_name:"",timestamp:0,url:"",source:"export"};}
    const step = (raw && typeof raw === "object" ? normalizeAssertion(JSON.parse(JSON.stringify(raw))) : { id: `invalid-${index}`, action: "invalid" }) as FlowStep;
    if (!step || typeof step.id !== "string" || !step.id || step.id.length > 300 || hasControl(step.id) || seen.has(step.id)) issue("STEP_ID", "Every expanded step needs a distinct stable identifier.", index); seen.add(step.id);
    if (["native_click", "native_input", "native_keypress"].includes(step.action)) step.action = step.action.slice(7);
    if(input.target==="appium-ts"){if(!["api","mobile"].includes(step.action))issue("NATIVE_EXPORT_ACTION","Appium projects use typed mobile and HTTP API steps.",index);if(step.action==="mobile"){try{validateMobileStep(step);}catch{issue("NATIVE_EXPORT_ACTION","The native step definition is invalid.",index);}if(!["tap","doubleTap","longPress","type","clear","swipe","wait","assert","capture","back","home","hideKeyboard","rotate","launchApp","terminateApp","switchContext","acceptAlert","dismissAlert"].includes(step.mobile?.command||""))issue("NATIVE_EXPORT_QUALITY","This native quality/resilience command requires the TestImprint device runtime and is not omitted.",index);}}
    const extended=input.target==="playwright-ts"&&["advanced","browserContext"].includes(step.action);
    if (!(input.target==="appium-ts"&&step.action==="mobile")&&!extended&&!["navigate", "launch", "click", "input", "select", "keypress", "wait", "assert", "capture", "api"].includes(step.action)) issue("ACTION_UNSUPPORTED", `Action ${String(step.action).slice(0, 60)} is unsupported; it is never replaced or dropped.`, index);
    if ((step.mobile&&input.target!=="appium-ts") || step.advanced&&input.target!=="playwright-ts" || step.executionContext&&input.target!=="playwright-ts") issue("ACTION_UNSUPPORTED", "The selected target cannot reproduce this native, advanced or browser-context definition.", index);
    if(input.target==="playwright-ts"){
      try{validateBrowserContextStep(step);validateAdvancedStep(step);}catch{issue("ADVANCED_INVALID","The typed browser context or advanced block is invalid.",index);}
      const a=step.advanced;
      if(a){
        if(["inboxWait","inboxTotp"].includes(a.kind)||a.kind==="downloadCheck"&&(a.pdf||a.zip||a.image))issue("ADVANCED_UNSUPPORTED","Inbox adapters and PDF/ZIP/image download parsers require the TestImprint runtime and are not silently omitted.",index);
        if(a.kind==="branch"){a.thenSteps=(a.thenSteps||[]).map(child=>prepare(child,index,depth+1));if(a.elseSteps)a.elseSteps=a.elseSteps.map(child=>prepare(child,index,depth+1));}
        if(a.kind==="loop")a.body=(a.body||[]).map(child=>prepare(child,index,depth+1));
        if(a.kind==="actors"){for(const actor of a.actors||[]){actor.steps=(actor.steps||[]).map(child=>prepare(child,index,depth+1));if(actor.steps.some(child=>child.advanced?.kind==="actors"))issue("ADVANCED_UNSUPPORTED","Nested actor groups cannot be exported.",index);if(actor.url)actor.url=protectUrl(actor.url,step,"actor."+actor.name+".url");for(const[key,value]of Object.entries(actor.variables||{}))if(sensitiveKey.test(key))actor.variables![key]=protect(value,step,"actor."+actor.name+"."+key);}}
      }
      if(step.browserContext?.url)step.browserContext.url=protectUrl(step.browserContext.url,step,"context.url");
    }
    if (input.target === "pest-laravel-api" && step.action !== "api") issue("API_ONLY_TARGET", "Pest/Laravel HTTP API export accepts API steps only.", index);
    if (["click", "input", "select", "capture"].includes(step.action) && !step.selector) issue("SELECTOR_REQUIRED", "This browser action requires a selector.", index);
    if (step.action === "keypress" && !step.value) issue("KEYPRESS_VALUE", "A recorded key press needs an explicit key; no Enter press is inferred.", index);
    if (step.action === "wait" && step.value && !step.value.includes("{{") && Number.parseInt(step.value, 10) > 60000) issue("WAIT_LIMIT", "Exported waits are bounded to60 seconds.", index);
    if (step.action === "capture" && (!step.capture_name || !/^[\w.-]{1,100}$/.test(step.capture_name))) issue("CAPTURE_NAME", "Capture names must contain only letters, digits, underscores, dots or dashes.", index);
    try { validateAssertion(step); }
    catch (error) { issue("ASSERTION_UNSUPPORTED", error instanceof Error ? error.message : "Invalid assertion.", index); }
    if (step.action === "assert" && step.assertion_type !== "url" && !step.selector) issue("SELECTOR_REQUIRED", "Element assertions require a selector.", index);
    if (input.target === "pest-browser" && step.selector && /(?:>>|(?:xpath|text|role|internal)=|^\/\/|:has-text\(|:text(?:-is|-matches)?\(|:visible|:nth\(|:nth-match\(|:light\(|:near\(|:left-of\(|:right-of\(|:above\(|:below\()/i.test(step.selector)) issue("SELECTOR_UNSUPPORTED", "Pest browser export requires standard CSS selectors; Playwright engine selectors are not silently converted.", index);
    if (input.target === "pest-browser" && step.action === "keypress" && !step.selector) issue("KEYPRESS_UNSUPPORTED", "Pest keyboard export requires the recorded target selector.", index);
    if(step.mobile?.value&&(step.mobile.secret||step.sensitive))step.mobile.value=protect(step.mobile.value,step,"mobile.value");
    if (step.sensitive === true || step.action === "input" && sensitiveKey.test(step.selector || "")) { if (step.value !== undefined) step.value = protect(step.value, step, "value"); }
    if (typeof step.url === "string") step.url = protectUrl(step.url, step, "url");
    if (["navigate", "launch"].includes(step.action) && step.value) step.value = protectUrl(step.value, step, "value-url");
    if (step.action === "api") {
      const api = step.api;
      if (!api || !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(api.method) || !api.url) issue("API_INVALID", "API steps need a supported HTTP method and URL.", index);
      else {
        if (api.timeoutMs !== undefined && (!Number.isInteger(api.timeoutMs) || api.timeoutMs < 100 || api.timeoutMs > 30000)) issue("API_TIMEOUT", "API timeout must be between100 and30000ms.", index);
        if (["GET", "HEAD"].includes(api.method) && api.body) issue("API_BODY", "GET and HEAD cannot have a request body.", index);
        if (api.assertions?.xml?.length || api.assertions?.soapFault !== undefined ||
            isSoapRequest(api) || (isXmlBody(api) && references(api.body).length)) {
          issue("API_XML_UNSUPPORTED", "Use the TestImprint runner for SOAP faults, XML assertions and variable escaping in XML requests.", index);
        }
        if (api.assertions?.schema && (input.target !== "playwright-ts" || !boundedSchema(api.assertions.schema) || JSON.stringify(api.assertions.schema).length > 32768)) issue("API_SCHEMA_UNSUPPORTED", "Only the TypeScript target exports bounded, local-reference JSON Schema Draft7 assertions.", index);
        const lowerHeaders = new Set<string>();
        for (const [key, value] of Object.entries(api.headers || {})) { if (typeof value !== "string" || /[\r\n]/.test(value) || !/^[!#$%&'*+.^_`|~\w-]+$/.test(key) || /^(host|connection|proxy-.+|transfer-encoding|content-length|upgrade|accept-encoding)$/i.test(key) || lowerHeaders.has(key.toLowerCase())) issue("API_HEADER", "The API request contains an invalid/reserved/duplicate header.", index); lowerHeaders.add(key.toLowerCase()); if (sensitiveKey.test(key)) api.headers![key] = protect(String(value), step, `header.${key}`); }
        api.url = protectUrl(api.url, step, "api.url");
        if (api.body) {
          if (step.sensitive) api.body = protect(api.body, step, "body");
          else { try {
            let changed = false, wholeBody = false;
            const scrub = (value: unknown, path: string): unknown => Array.isArray(value) ? value.map((item, itemIndex) => scrub(item, `${path}.${itemIndex}`)) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => {
              if (sensitiveKey.test(key) && item !== null && item !== "") { if (typeof item !== "string") { wholeBody = true; return [key, item]; } const safe = protect(item, step, `${path}.${key}`); changed ||= safe !== item; return [key, safe]; }
              return [key, scrub(item, `${path}.${key}`)];
            })) : value;
            const safe = scrub(JSON.parse(api.body), "body");
            if (wholeBody) api.body = placeholder(step, "body"); else if (changed) api.body = JSON.stringify(safe);
          } catch { api.body = api.body.replace(/((?:^|&)(?:password|secret|token|api_key)=)([^&]*)/gi, (_whole, prefix: string, content: string) => prefix + protect(content, step, "form-body." + prefix.split("=")[0])); } }
        }
        for (const assertion of api.assertions?.json || []) { if (!["exists", "equals", "contains", "type"].includes(assertion.operator) || typeof assertion.path !== "string" || assertion.path.length > 512 || /(?:^|[./])(?:__proto__|prototype|constructor)(?:$|[./])/.test(assertion.path) || assertion.operator !== "exists" && !Object.hasOwn(assertion, "value") || assertion.operator === "contains" && typeof assertion.value !== "string") issue("API_ASSERTION", "This JSON assertion is invalid or cannot be reproduced exactly.", index); }
        for (const capture of api.captures || []) if (!/^[\w.-]{1,100}$/.test(capture.name) || typeof capture.path !== "string" || capture.path.length > 512 || capture.source && !["json", "header", "status"].includes(capture.source)) issue("API_CAPTURE", "API captures require safe names, bounded paths and a supported source.", index);
        const statuses = api.assertions?.status; if (statuses !== undefined && (![statuses].flat().length || ![statuses].flat().every((status) => Number.isInteger(status) && status >= 100 && status <= 599))) issue("API_STATUS", "Expected status must contain HTTP status codes.", index);
      }
    }
    for (const rawUrl of [step.action === "api" ? step.api?.url : step.url, ["navigate", "launch"].includes(step.action) ? step.value : undefined].filter((value): value is string => !!value)) { try { if (/^[a-z][a-z0-9+.-]*:/i.test(rawUrl)) { const url = new URL(rawUrl); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) issue("URL_UNSUPPORTED", "Execution URLs must be HTTP(S) without embedded credentials.", index); } } catch { /* Relative URLs resolve against the explicit runtime base URL. */ } }
    // Recorder annotations can contain page text; only execution fields belong in an export.
    const executable = new Set(["id", "action", "selector", "value", "url", "sensitive", "assertion_type", "capture_name", "api", "mobile","advanced","browserContext","executionContext"]);
    return Object.fromEntries(Object.entries(step).filter(([key]) => executable.has(key))) as FlowStep;
  };
  const steps=rawSteps.map((raw,index)=>prepare(raw,index));
  const use = (value: unknown,captured:Set<string>) => references(value).forEach((key) => { bind(key); if (!captured.has(key)) bindings[key].required = true; });
  const analyze=(items:FlowStep[],captured:Set<string>)=>{for(const step of items){use({selector:step.selector,value:step.value,url:step.url,browserContext:step.browserContext,executionContext:step.executionContext},captured);
    if(step.action==="mobile"&&step.mobile){use(step.mobile,captured);if(step.mobile.command==="capture"&&step.mobile.captureName){captured.add(step.mobile.captureName);bind(step.mobile.captureName,step.mobile.secret!==false);}}
    else if(step.action==="api"&&step.api){const{assertions,captures,...request}=step.api;use(request,captured);for(const capture of captures||[]){captured.add(capture.name);bind(capture.name,capture.secret!==false&&capture.source!=="status");}use(assertions,captured);}
    else if(step.action==="capture"&&step.capture_name){captured.add(step.capture_name);bind(step.capture_name,step.sensitive!==false);}
    const a=step.advanced;if(!a)continue;
    if(a.kind==="branch"||a.kind==="loop"||a.kind==="waitCondition"){use(a.condition,captured);if(a.condition.source==="variable"){bind(a.condition.name);if(a.condition.operator!=="exists"&&!captured.has(a.condition.name))bindings[a.condition.name].required=true;}}
    if(a.kind==="branch"){const yes=new Set(captured),no=new Set(captured);analyze(a.thenSteps,yes);analyze(a.elseSteps||[],no);for(const key of yes)if(no.has(key))captured.add(key);}
    else if(a.kind==="loop")analyze(a.body,new Set(captured));
    else if(a.kind==="actors"){const published=new Set<string>();const collect=(children:FlowStep[])=>{for(const child of children){if(child.advanced?.kind==="publish")published.add(child.advanced.name);collect(advancedChildren(child));}};for(const actor of a.actors)collect(actor.steps);for(const actor of a.actors){use({url:actor.url,variables:actor.variables},captured);analyze(actor.steps,new Set([...captured,...Object.keys(actor.variables||{}),...published]));}for(const key of published)captured.add(key);}
    else if(a.kind==="publish"){bind(a.variable);if(!captured.has(a.variable))bindings[a.variable].required=true;captured.add(a.name);bind(a.name,a.secret!==false);}
    else if(a.kind!=="waitCondition")use(a,captured);
  }};
  analyze(steps,new Set());
  let resources:PreparedProject["resources"];
  if(input.target==="playwright-ts"){
    const mocks=structuredClone(definition?.networkMocks||[])as NetworkMock[];
    try{validateNetworkMocks(mocks);}catch{issue("NETWORK_MOCKS","The frozen mock definitions are invalid.");}
    const scrub=(value:unknown,path:string,step:FlowStep):unknown=>Array.isArray(value)?value.map((entry,index)=>scrub(entry,path+"."+index,step)):value&&typeof value==="object"?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,sensitiveKey.test(key)&&typeof item==="string"?protect(item,step,path+"."+key):scrub(item,path+"."+key,step)])):value;
    const safeMocks=mocks.map((mock,index)=>({...scrub(mock,"mock",{id:"mock:"+(mock.id||index),action:"api"}as FlowStep)as NetworkMock,id:mock.id||"mock-"+(index+1)}));use(safeMocks,new Set());
    let runnerLab:RunnerLabResources|undefined;
    if(definition?.runnerLab){const raw=object(definition.runnerLab);if(raw.schemaVersion!==1||!Array.isArray(raw.fixtures)||raw.fixtures.length>25)issue("RUNNER_RESOURCES","Only bounded frozen fixture resources can be exported.");else{runnerLab={schemaVersion:1,fixtures:raw.fixtures as RunnerLabResources["fixtures"]};let bytes=0;const ids=new Set<string>();for(const fixture of runnerLab.fixtures){try{const buffer=Buffer.from(fixture.dataBase64,"base64");bytes+=buffer.length;if(!fixture.id||ids.has(fixture.id)||typeof fixture.fileName!=="string"||/[\\/]/.test(fixture.fileName)||fixture.fileName.length>200||buffer.length!==fixture.size||createHash("sha256").update(buffer).digest("hex")!==fixture.sha256||bytes>4*1024*1024)throw Error();ids.add(fixture.id);}catch{issue("RUNNER_RESOURCES","Frozen fixtures need valid names, sizes and SHA256 checksums, within4MiB total.");}}}}
    resources={networkMocks:safeMocks,...(runnerLab?{runnerLab}:{})};
  }
  if(input.target==="appium-ts"){for(const key of ["APPIUM_SERVER_URL","APPIUM_CAPABILITIES_JSON"]){bind(key,key.endsWith("JSON"));bindings[key].required=true;}for(const key of ["APPIUM_USERNAME","APPIUM_ACCESS_KEY"])bind(key,true);if(Object.keys(profile).length)issue("DEVICE_PROFILE","Appium projects use the explicit APPIUM_CAPABILITIES_JSON hardware target, not browser emulation profiles.");}
  const hasBrowser = input.target!=="appium-ts"&&steps.some((step) => step.action !== "api"), hasApi = steps.some((step) => step.action === "api");
  const needsBase = hasBrowser || steps.some((step) => step.api && !/^https?:\/\//i.test(step.api.url));
  if (needsBase) { bind("TESTIMPRINT_BASE_URL"); bindings.TESTIMPRINT_BASE_URL.required = true; }
  if (!hasBrowser && Object.keys(profile).length) warnings.push("This API-only project does not apply browser viewport/device settings.");
  if (input.target === "pest-browser") warnings.push("Pest browser selectors are compiled as explicit standard CSS first matches. No XPath/Playwright-special selector or app-container behavior is inferred.");
  warnings.push("Environment values are never embedded. Browser navigation origins use TESTIMPRINT_BASE_URL; absolute API URLs retain their recorded host and API cookies remain isolated from browser cookies.");
  const requiredEnvironment = [...new Set(Object.values(bindings).filter((binding) => binding.required).map((binding) => binding.environmentName))].sort(); const codeId = stableCodeId(flow.id);
  return { input, steps, resources, hasBrowser, hasApi, browser, bindings, requiredEnvironment, secretEnvironment: Object.values(bindings).filter((binding) => binding.secret).map((binding) => binding.environmentName), className: `TestImprintFlow_${codeId}Test`, testName: `testimprint_flow_${codeId}`, capability: { supported: issues.length === 0, issues, warnings, platformChecks }, metadata: { flowId: flow.id, definitionHash: flow.definitionHash, ...(flow.revisionId ? { revisionId: flow.revisionId } : {}), ...(input.options?.generationId ? { generationId: input.options.generationId } : {}), environmentVariables: requiredEnvironment } };
}
