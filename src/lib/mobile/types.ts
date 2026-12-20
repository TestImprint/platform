export type MobilePlatform = "android" | "ios";
export type MobileDriver = "playwright-android" | "appium";
export type MobileDeviceKind = "physical" | "emulator" | "simulator" | "cloud";
export type MobileSelector = {
  using: "accessibility id" | "id" | "xpath" | "css selector" | "-android uiautomator" | "-ios predicate string" | "-ios class chain";
  value: string;
};

/** Stored inside a FlowStep with action:'mobile'. Credentials never belong here. */
export type MobileStepDefinition = {
  command: "tap" | "doubleTap" | "longPress" | "type" | "clear" | "swipe" | "wait" | "assert" | "capture" | "back" | "home" | "hideKeyboard" | "rotate" | "launchApp" | "terminateApp" | "switchContext" | "acceptAlert" | "dismissAlert" | "measureStartup" | "assertMemory" | "assertNoCrashes" | "setNetwork" | "setPermission" | "backgroundApp" | "resumeApp" | "enrollBiometric" | "sendBiometricMatch" | "assertBiometricEnrollment";
  selector?: MobileSelector;
  value?: string;
  timeoutMs?: number;
  durationMs?: number;
  direction?: "up" | "down" | "left" | "right";
  from?: { x: number; y: number };
  to?: { x: number; y: number };
  assertion?: { kind: "exists" | "visible" | "text" | "value"; operator?: "equals" | "contains"; expected?: string };
  captureName?: string;
  secret?: boolean;
  orientation?: "PORTRAIT" | "LANDSCAPE";
  context?: string;
  appId?: string;
  startupMode?: "cold" | "warm";
  maxDurationMs?: number;
  /** Budget in MiB (1024 KiB) of Android total proportional set size. */
  maxMemoryMb?: number;
  networkProfile?: "online" | "offline" | "slow-3g" | "fast-3g" | "lte";
  permission?: { name: string; state: "grant" | "deny" | "reset" };
  backgroundSeconds?: number;
  biometricEnrolled?:boolean;
  biometricType?:"faceId"|"touchId";
  biometricMatch?:"pass"|"fail"|"cancel";
};

export type NativeQualityCheck = {
  stepId: string; kind: "startup" | "memory" | "crash" | "network" | "permission" | "lifecycle" | "biometric";
  status: "passed" | "failed" | "unsupported" | "error";
  startedAt: string; finishedAt: string; source: string;
  metric?: { name: string; value: number; unit: string; maximum?: number; includesDriverLatency?: boolean };
  details?: Record<string, unknown>; message?: string;
};
export type NativeQualityReport = { schemaVersion: 1; startedAt: string; finishedAt?: string; checks: NativeQualityCheck[]; capabilities: Array<{ name: string; supported: boolean | null; reason?: string }> };

export type FrozenMobileTarget = {
  schemaVersion: 1;
  deviceId: string;
  deviceKind: MobileDeviceKind;
  platform: MobilePlatform;
  driver: MobileDriver;
  mode: "web" | "native";
  deviceName: string;
  platformVersion: string;
  udid?: string;
  browserName?: "Chrome" | "Safari";
  providerId?: string;
  connectionConfig?: { serverUrl?: string; region?: string; projectName?: string; buildName?: string;local?:boolean;localIdentifier?:string;enableBiometric?:boolean };
  appBuildId?: string;
  app?: { kind: "local" | "remote"; fileName?: string; downloadPath?: string; checksum?: string; remoteRef?: string; appPackage?: string; bundleId?: string };
  options: { orientation?: "PORTRAIT" | "LANDSCAPE"; noReset?: boolean; autoGrantPermissions?: boolean; autoAcceptAlerts?: boolean };
  cohortKey: string;
};

/** Decrypted connector-only transport configuration, never persisted as run evidence. */
export type MobileConnection = { serverUrl: string; username?: string; accessKey?: string; capabilities?: Record<string, unknown> };
export type DiscoveredMobileDevice = { udid: string; name: string; platform: MobilePlatform; platformVersion: string; kind: Exclude<MobileDeviceKind, "cloud">; driver: MobileDriver; capabilities: { web: boolean; native: boolean; browsers: string[] } };
export type MobileEvidence = { stepIndex?: number; stepId?: string; category: "screenshot" | "video" | "device-log" | "page-source" | "dom-snapshot" | "execution-events"; mimeType: string; fileName: string; data: string; encoding: "base64" | "utf8"; redacted?: boolean; metadata?: Record<string, unknown> };
