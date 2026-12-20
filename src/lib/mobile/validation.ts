import type { MobileStepDefinition } from "./types";

const commands = new Set(["tap", "doubleTap", "longPress", "type", "clear", "swipe", "wait", "assert", "capture", "back", "home", "hideKeyboard", "rotate", "launchApp", "terminateApp", "switchContext", "acceptAlert", "dismissAlert", "measureStartup", "assertMemory", "assertNoCrashes", "setNetwork", "setPermission", "backgroundApp", "resumeApp", "enrollBiometric", "sendBiometricMatch", "assertBiometricEnrollment"]);
const strategies = new Set(["accessibility id", "id", "xpath", "css selector", "-android uiautomator", "-ios predicate string", "-ios class chain"]);

export function validateMobileStep(step: { action: string; mobile?: MobileStepDefinition }): void {
  if (step.action !== "mobile") return;
  const value = step.mobile;
  if (!value || !commands.has(value.command)) throw new Error("Choose a supported mobile command.");
  for (const name of ["timeoutMs", "durationMs"] as const) if (value[name] !== undefined && (!Number.isInteger(value[name]) || value[name]! < 100 || value[name]! > (name === "timeoutMs" ? 60_000 : 10_000))) throw new Error(`${name} is outside its supported range.`);
  if (value.selector && (!strategies.has(value.selector.using) || typeof value.selector.value !== "string" || !value.selector.value.trim() || value.selector.value.length > 2000)) throw new Error("Mobile selector must use a supported strategy and a nonempty value.");
  if (["type", "clear", "assert", "capture"].includes(value.command) && !value.selector) throw new Error("This mobile command requires a selector.");
  if (["tap", "doubleTap", "longPress"].includes(value.command) && !value.selector && !value.from) throw new Error("Choose an element or coordinates for the gesture.");
  for (const point of [value.from, value.to]) if (point && (![point.x, point.y].every((number) => Number.isFinite(number) && number >= 0 && number <= 10_000))) throw new Error("Gesture coordinates must be between 0 and 10000.");
  if (value.command === "swipe" && !value.direction && !(value.from && value.to)) throw new Error("A swipe needs a direction or start and end coordinates.");
  if (value.direction && !["up", "down", "left", "right"].includes(value.direction)) throw new Error("Invalid swipe direction.");
  if (value.command === "rotate" && !["PORTRAIT", "LANDSCAPE"].includes(value.orientation || "")) throw new Error("Choose portrait or landscape orientation.");
  if (value.command === "type" && typeof value.value !== "string") throw new Error("Type requires a text value.");
  if (value.value !== undefined && (typeof value.value !== "string" || value.value.length > 20_000)) throw new Error("Mobile text exceeds 20000 characters.");
  if (value.command === "assert" && (!value.assertion || !["exists", "visible", "text", "value"].includes(value.assertion.kind))) throw new Error("Choose an assertion type.");
  if (value.assertion?.operator && !["equals", "contains"].includes(value.assertion.operator)) throw new Error("Invalid mobile assertion operator.");
  if (value.command === "capture" && !/^[A-Za-z][\w.-]{0,63}$/.test(value.captureName || "")) throw new Error("Capture requires a valid variable name.");
  if (value.command === "switchContext" && (!value.context || value.context.length > 200)) throw new Error("Choose a native or WebView context name.");
  if (value.appId && !/^[A-Za-z0-9_.-]{1,250}$/.test(value.appId)) throw new Error("Invalid mobile app identifier.");
  if (value.command === "measureStartup" && (!value.selector || !Number.isFinite(value.maxDurationMs) || value.maxDurationMs! < 100 || value.maxDurationMs! > 120_000)) throw new Error("Startup measurement needs a readiness selector and a budget between 100 and 120000ms.");
  if (value.startupMode !== undefined && !["cold", "warm"].includes(value.startupMode)) throw new Error("Startup mode must be cold or warm.");
  if (value.command === "assertMemory" && (!Number.isFinite(value.maxMemoryMb) || value.maxMemoryMb! <= 0 || value.maxMemoryMb! > 32768)) throw new Error("Memory budget must be greater than zero and at most 32768MiB.");
  if (value.command === "setNetwork" && !["online", "offline", "slow-3g", "fast-3g", "lte"].includes(value.networkProfile || "")) throw new Error("Choose a supported network profile.");
  if (value.command === "setPermission" && (!value.permission || !/^[A-Za-z][A-Za-z0-9_.-]{0,199}$/.test(value.permission.name) || !["grant", "deny", "reset"].includes(value.permission.state))) throw new Error("Permission changes need a supported permission name and grant, deny or reset state.");
  if(value.biometricEnrolled!==undefined&&typeof value.biometricEnrolled!=="boolean")throw Error("Biometric enrollment must be boolean.");
  if(value.biometricType!==undefined&&!["faceId","touchId"].includes(value.biometricType))throw Error("Choose faceId or touchId.");
  if(value.command==="sendBiometricMatch"&&!["pass","fail","cancel"].includes(value.biometricMatch||""))throw Error("Choose a simulated biometric outcome.");
  if (value.backgroundSeconds !== undefined && (!Number.isFinite(value.backgroundSeconds) || value.backgroundSeconds < 0 || value.backgroundSeconds > 300)) throw new Error("Background duration must be between 0 and 300 seconds.");
}
