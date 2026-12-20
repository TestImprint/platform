import { AppiumSession } from "./appium";
import { createRunnerContext } from "../runner/step-executor";
import { maskSecrets } from "../../server/secret-crypto";
import type { StudioCompletion, StudioDriverState, StudioJob, StudioSnapshot } from "./studio-types";

/** Runs only fixed, validated mobile commands; it cannot execute arbitrary scripts. */
export async function executeStudioJob(job: StudioJob, options: { appPath?: string; signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<StudioCompletion> {
  const session = new AppiumSession(job.target, job.connection, options.signal, options.fetcher);
  session.id = job.driverState?.sessionId || "";
  const context = createRunnerContext({ vars: job.driverState?.variables || {}, secretValues: [...new Set([...(job.driverState?.secretValues || []), ...[job.connection.username, job.connection.accessKey].filter((value): value is string => !!value)])] });
  let sensitiveMedia = job.driverState?.sensitiveMedia ?? false;
  let sensitiveInput = false;
  let originalOrientation = job.driverState?.originalOrientation;
  const state = (): StudioDriverState => ({ sessionId: session.id, variables: context.vars, secretValues: context.secretValues, sensitiveMedia, creationUncertain: session.creationUncertain, originalOrientation });
  try {
    if (job.type === "stop") { if (session.id && originalOrientation) await session.command("POST", "/orientation", { orientation: originalOrientation }); await session.close(); return { driverState: state() }; }
    if (job.type === "start") {
      if (session.id) throw new Error("This Studio session already started; start commands are not replayed.");
      await session.start(options.appPath);
      try { originalOrientation = await session.command<string>("GET", "/orientation"); } catch { /* Drivers without orientation support still permit inspection. */ }
      if (job.target.mode === "web" && job.payload.targetUrl) await session.command("POST", "/url", { url: job.payload.targetUrl });
    } else if (!session.id) throw new Error("The Studio driver session is unavailable. Close this session and start a new one.");
    if (job.type === "action") {
      const action = job.payload.action;
      if (!action) throw new Error("Studio command is missing its action.");
      if (action.type === "navigate") { if (job.target.mode !== "web") throw new Error("Navigation is available only in mobile web mode."); await session.command("POST", "/url", { url: action.url }); }
      else {
        if (action.mobile.command === "type" && action.mobile.selector) {
          const element = await session.find(action.mobile.selector);
          const password = await session.element<string>(element, "/attribute/password").catch(() => "");
          const name = await session.element<string>(element, "/name").catch(() => "");
          const type = await session.element<string>(element, "/attribute/type").catch(() => "");
          sensitiveInput = String(password) === "true" || /SecureTextField|password/i.test(`${name} ${type}`);
          if (sensitiveInput) action.mobile = { ...action.mobile, secret: true };
        }
        if (action.mobile.secret || action.mobile.command === "capture" && action.mobile.secret !== false) sensitiveMedia = true;
        await session.executeMobile(action.mobile, context);
      }
    }
    const source = await session.command<string>("GET", "/source");
    const secureField = /(?:password=["']true|type=["'][^"']*(?:SecureTextField|password)|secure=["']true)/i.test(source);
    const rect = await session.command<{ width: number; height: number }>("GET", "/window/rect");
    const snapshot: StudioSnapshot = { capturedAt: new Date().toISOString(), source: redactStudioSource(source, context.secretValues), width: Math.max(1, Math.min(10_000, rect.width)), height: Math.max(1, Math.min(10_000, rect.height)) };
    if (sensitiveMedia || secureField) snapshot.screenshotWithheld = "Screen capture is hidden while a sensitive field or captured secret could be visible. Source values are redacted.";
    else {
      const encoded = await session.command<string>("GET", "/screenshot");
      if (typeof encoded !== "string" || encoded.length > 3 * 1024 * 1024 || !Buffer.from(encoded, "base64").subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error("Studio screenshot must be a PNG smaller than 2 MB.");
      snapshot.screenshot = encoded;
    }
    try { snapshot.context = await session.command<string>("GET", "/context"); } catch { /* Some drivers use the Appium context extension only. */ }
    return { snapshot, driverState: state(), sensitiveInput, actualDevice: Object.fromEntries(Object.entries(session.capabilities).filter(([key]) => /^(platformName|platformVersion|deviceName|browserName|appium:(platformVersion|deviceName))$/.test(key))) };
  } catch (error) {
    const message = maskSecrets(error instanceof Error ? error.message : "Studio driver failed.", context.secretValues).slice(0, 1500);
    // A failed action is never replayed. Keep an existing session available for
    // inspection/explicit stop; uncertain creation/failed stop must quarantine.
    let cleanupRequired = session.creationUncertain || job.type === "stop";
    if (job.type === "start" || job.type === "stop" || options.signal?.aborted) {
      try { await session.close(); } catch { cleanupRequired = true; }
    }
    return { error: message, driverState: state(), cleanupRequired };
  }
}

export function redactStudioSource(source: string, secrets: string[] = []): string {
  const escaped = secrets.map((value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;"));
  return maskSecrets(source, [...secrets, ...escaped])
    .replace(/<[^>]*(?:password=["']true|secure=["']true|SecureTextField|type=["']password)[^>]*>/gi, (tag) => tag.replace(/\b(text|label|name|value)=("[^"]*"|'[^']*')/gi, '$1="[REDACTED]"'))
    .replace(/\b(value|token|authorization)=("[^"]*"|'[^']*')/gi, '$1="[REDACTED]"')
    .slice(0, 256 * 1024);
}
