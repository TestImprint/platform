import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DiscoveredMobileDevice, MobileDriver } from "./types";

const run = promisify(execFile);
export type DiscoveryCommand = (program: string, args: string[]) => Promise<string>;
export const localCommand: DiscoveryCommand = async (program, args) => (await run(program, args, { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true })).stdout;

export function parseAdbDevices(output: string): Array<{ udid: string; name: string }> {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = /^(\S+)\s+device(?:\s|$)(.*)$/.exec(line.trim());
    if (!match || !/^[A-Za-z0-9_.:[\]-]{1,200}$/.test(match[1])) return [];
    return [{ udid: match[1], name: /\bmodel:(\S+)/.exec(match[2])?.[1].replaceAll("_", " ") || match[1] }];
  });
}

export function parseIosSimulators(output: string): DiscoveredMobileDevice[] {
  const parsed = JSON.parse(output) as { devices?: Record<string, Array<{ udid: string; name: string; state: string; isAvailable?: boolean }>> };
  return Object.entries(parsed.devices ?? {}).filter(([runtime]) => /iOS-\d/.test(runtime)).flatMap(([runtime, devices]) => devices.filter((device) => device.isAvailable !== false && device.state === "Booted").map((device) => ({ udid: device.udid, name: device.name, platform: "ios" as const, platformVersion: runtime.split("iOS-")[1]?.replaceAll("-", ".") || "unknown", kind: "simulator" as const, driver: "appium" as const, capabilities: { web: true, native: true, browsers: ["Safari"] } })));
}

export function parseIosDevices(output: string): DiscoveredMobileDevice[] {
  const parsed = JSON.parse(output) as { result?: { devices?: Array<{ identifier?: string; hardwareProperties?: { udid?: string; productType?: string; deviceType?: string }; deviceProperties?: { name?: string; osVersionNumber?: string; developerModeStatus?: string }; connectionProperties?: { tunnelState?: string; pairingState?: string } }> } };
  return (parsed.result?.devices ?? []).flatMap((device) => {
    const properties = device.deviceProperties ?? {}, hardware = device.hardwareProperties ?? {};
    const udid = hardware.udid;
    if (!udid || properties.developerModeStatus !== "enabled" || device.connectionProperties?.pairingState !== "paired" || device.connectionProperties?.tunnelState !== "connected") return [];
    if (hardware.productType && !/^(iPhone|iPad)/.test(hardware.productType) || hardware.deviceType && !/^(iPhone|iPad)$/.test(hardware.deviceType)) return [];
    return [{ udid, name: properties.name || hardware.productType || udid, platform: "ios" as const, platformVersion: properties.osVersionNumber || "unknown", kind: "physical" as const, driver: "appium" as const, capabilities: { web: true, native: true, browsers: ["Safari"] } }];
  });
}

export async function discoverMobileDevices(options: { command?: DiscoveryCommand; androidDriver?: MobileDriver; ios?: boolean } = {}): Promise<{ devices: DiscoveredMobileDevice[]; errors: string[] }> {
  const command = options.command ?? localCommand;
  const devices: DiscoveredMobileDevice[] = [], errors: string[] = [];
  try {
    const adb = process.env.TESTIMPRINT_ADB_PATH || "adb";
    for (const device of parseAdbDevices(await command(adb, ["devices", "-l"]))) {
      try {
        const version = (await command(adb, ["-s", device.udid, "shell", "getprop", "ro.build.version.release"])).trim();
        const emulator = device.udid.startsWith("emulator-") || (await command(adb, ["-s", device.udid, "shell", "getprop", "ro.kernel.qemu"])).trim() === "1";
        const driver = options.androidDriver ?? "playwright-android";
        devices.push({ ...device, platform: "android", platformVersion: version || "unknown", kind: emulator ? "emulator" : "physical", driver, capabilities: { web: true, native: driver === "appium", browsers: ["Chrome"] } });
      } catch { errors.push(`Could not inspect Android device ${device.udid}.`); }
    }
  } catch { errors.push("ADB discovery is unavailable. Install Android platform tools and authorize attached devices."); }
  if (options.ios ?? process.platform === "darwin") {
    try { devices.push(...parseIosSimulators(await command("xcrun", ["simctl", "list", "devices", "--json"]))); }
    catch { errors.push("iOS simulator discovery is unavailable; install Xcode and boot a simulator."); }
    try { devices.push(...parseIosDevices(await command("xcrun", ["devicectl", "list", "devices", "--json-output", "/dev/stdout"]))); }
    catch { errors.push("Physical iOS discovery is unavailable; configure Xcode, device pairing and Developer Mode."); }
  }
  return { devices, errors };
}
