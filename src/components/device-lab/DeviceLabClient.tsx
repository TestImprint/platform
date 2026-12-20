import Icon from "../navbar/Icon";
import "../execution.css";
import { can } from "@/lib/permissions";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { locationsQueryOptions } from "@/lib/api";
import {
  deviceLabKeys,
  labAppsQuery,
  labDevicesQuery,
  labMutation,
  labProvidersQuery,
  labSessionsQuery,
  type LabApp,
  type LabDevice,
  type LabProvider,
} from "@/lib/device-lab-api";
import { DeviceAvailability, labInput } from "./MobileTargetPicker";

const DeviceSetupWizard = lazy(() => import("./DeviceSetupWizard"));
const LiveDeviceStudio = lazy(() => import("./LiveDeviceStudio"));
const NativeFlowBuilder = lazy(() => import("./NativeFlowBuilder"));
const button = "ex-button ex-primary";
const secondary = "ex-button";
const panel = "ex-box";
type DeviceDraft = {
  name: string;
  platform: LabDevice["platform"];
  kind: LabDevice["kind"];
  driver: LabDevice["driver"];
  privateLocationId: string;
  providerId: string;
  udid: string;
  platformVersion: string;
  browserName: string;
  web: boolean;
  native: boolean;
  enabled: boolean;
};
const blankDevice: DeviceDraft = {
  name: "",
  platform: "android",
  kind: "emulator",
  driver: "appium",
  privateLocationId: "",
  providerId: "",
  udid: "",
  platformVersion: "",
  browserName: "Chrome",
  web: true,
  native: true,
  enabled: true,
};
type ProviderDraft = {
  name: string;
  provider: LabProvider["provider"];
  privateLocationId: string;
  serverUrl: string;
  region: string;
  projectName: string;
  buildName: string;
  username: string;
  accessKey: string;
  local: boolean;
  localIdentifier: string;
  enableBiometric: boolean;
};
const blankProvider: ProviderDraft = {
  name: "",
  provider: "appium",
  privateLocationId: "",
  serverUrl: "",
  region: "us-west-1",
  projectName: "",
  buildName: "",
  username: "",
  accessKey: "",
  local: false,
  localIdentifier: "",
  enableBiometric: false,
};

function Failure({ error }: { error: Error | null | undefined }) {
  return error ? (
    <p role="alert" className="mt-3 break-words text-xs leading-5 text-rose-300">
      {error.message}
    </p>
  ) : null;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0 space-y-2 text-xs text-slate-400">
      <span>{label}</span>
      {children}
    </label>
  );
}

export default function DeviceLabClient() {
  const { user } = useAuth();
  const workspace = user?.activeWorkspace;
  const admin = can(workspace, "integrations:manage");
  const canRun = can(workspace, "runs:execute");
  const canWrite = can(workspace, "flows:write");
  const canReleaseOthers = workspace?.role === "owner" || workspace?.role === "admin";
  const client = useQueryClient();
  const hash = useLocation({ select: (location) => location.hash });
  const devices = useQuery(labDevicesQuery());
  const apps = useQuery(labAppsQuery());
  const providers = useQuery(labProvidersQuery());
  const sessions = useQuery(labSessionsQuery());
  const locations = useQuery(locationsQueryOptions());
  const [tab, setTab] = useState<"devices" | "apps" | "providers" | "flows" | "wizard" | "studio">("devices");
  const [studioDeviceId, setStudioDeviceId] = useState<string>();
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceDraft>(blankDevice);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [provider, setProvider] = useState<ProviderDraft>(blankProvider);
  const [appName, setAppName] = useState("");
  const [appPlatform, setAppPlatform] = useState<"android" | "ios">("android");
  const [appSource, setAppSource] = useState<"file" | "remote" | "installed">("file");
  const [appFile, setAppFile] = useState<File | null>(null);
  const [remoteRef, setRemoteRef] = useState("");
  const [appPackage, setAppPackage] = useState("");
  const [bundleId, setBundleId] = useState("");
  const [fileKey, setFileKey] = useState(0);
  const [reservationMinutes, setReservationMinutes] = useState(15);
  const refresh = () => client.invalidateQueries({ queryKey: deviceLabKeys.all });
  useEffect(() => {
    if (hash === "app-builds") setTab("apps");
  }, [hash]);
  const saveDevice = useMutation({
    mutationFn: () =>
      labMutation(`devices${deviceId ? `/${deviceId}` : ""}`, deviceId ? "PATCH" : "POST", {
        name: device.name.trim(),
        platform: device.platform,
        kind: device.kind,
        driver: device.driver,
        privateLocationId: device.privateLocationId || null,
        providerId: device.providerId || null,
        ...(device.udid.trim() ? { udid: device.udid.trim() } : {}),
        ...(device.platformVersion.trim() ? { platformVersion: device.platformVersion.trim() } : {}),
        browserName: device.browserName || (device.platform === "ios" ? "Safari" : "Chrome"),
        capabilities: {
          web: device.web,
          native: device.native,
          browsers: device.web && device.browserName ? [device.browserName] : [],
        },
        ...(deviceId ? { enabled: device.enabled } : {}),
      }),
    onSuccess: async () => {
      await refresh();
      setDeviceId(null);
      setDevice(blankDevice);
    },
  });
  const removeDevice = useMutation({
    mutationFn: (id: string) => labMutation(`devices/${id}`, "DELETE"),
    onSuccess: refresh,
  });
  const saveProvider = useMutation({
    mutationFn: () =>
      labMutation(`providers${providerId ? `/${providerId}` : ""}`, providerId ? "PATCH" : "POST", {
        name: provider.name.trim(),
        provider: provider.provider,
        privateLocationId: provider.privateLocationId || null,
        config: {
          ...(provider.provider === "appium"
            ? { serverUrl: provider.serverUrl.trim() || undefined }
            : {
                region: provider.provider === "saucelabs" ? provider.region : undefined,
                projectName: provider.projectName.trim() || undefined,
                buildName: provider.buildName.trim() || undefined,
                ...(provider.provider === "browserstack"
                  ? {
                      local: provider.local,
                      localIdentifier: provider.localIdentifier || undefined,
                      enableBiometric: provider.enableBiometric,
                    }
                  : {}),
              }),
        },
        ...(provider.username || provider.accessKey
          ? {
              credentials: {
                username: provider.username || undefined,
                accessKey: provider.accessKey || undefined,
              },
            }
          : {}),
      }),
    onSuccess: async () => {
      await refresh();
      setProviderId(null);
      setProvider(blankProvider);
    },
  });
  const removeProvider = useMutation({
    mutationFn: (id: string) => labMutation(`providers/${id}`, "DELETE"),
    onSuccess: refresh,
  });
  const verifyProvider = useMutation({
    mutationFn: (id: string) =>
      labMutation<{ ok: boolean; verified: boolean; message: string }>(`providers/${id}/verify`, "POST"),
    onSuccess: refresh,
  });
  const upload = useMutation({
    mutationFn: async () => {
      if (appSource !== "file")
        return labMutation("apps", "POST", {
          name: appName.trim(),
          platform: appPlatform,
          ...(appSource === "remote" ? { remoteRef: remoteRef.trim() } : {}),
          appPackage: appPackage.trim() || undefined,
          bundleId: bundleId.trim() || undefined,
        });
      if (!appFile) throw new Error("Choose an app build file.");
      if (appFile.size > 200 * 1024 * 1024)
        throw new Error("App uploads are limited to 200 MB. Use a provider app reference for larger builds.");
      const data = new FormData();
      data.set("file", appFile);
      data.set("name", appName.trim());
      data.set("platform", appPlatform);
      if (appPackage.trim()) data.set("appPackage", appPackage.trim());
      if (bundleId.trim()) data.set("bundleId", bundleId.trim());
      return labMutation("apps", "POST", data);
    },
    onSuccess: async () => {
      await refresh();
      setAppName("");
      setAppFile(null);
      setRemoteRef("");
      setAppPackage("");
      setBundleId("");
      setFileKey((value) => value + 1);
    },
  });
  const removeApp = useMutation({
    mutationFn: (id: string) => labMutation(`apps/${id}`, "DELETE"),
    onSuccess: refresh,
  });
  const reserve = useMutation({
    mutationFn: (id: string) =>
      labMutation("sessions", "POST", { deviceId: id, durationMinutes: reservationMinutes }),
    onSuccess: refresh,
  });
  const release = useMutation({
    mutationFn: (id: string) => labMutation(`sessions/${id}`, "DELETE"),
    onSuccess: refresh,
  });
  const inventory = devices.data?.devices ?? [];
  const activeSessions =
    sessions.data?.sessions.filter(
      (session) => session.status === "active" && new Date(session.expiresAt).getTime() > Date.now(),
    ) ?? [];

  function editDevice(item: LabDevice) {
    setDeviceId(item.id);
    setDevice({
      name: item.name,
      platform: item.platform,
      kind: item.kind,
      driver: item.driver,
      privateLocationId: item.privateLocationId ?? "",
      providerId: item.providerId ?? "",
      udid: item.udid ?? "",
      platformVersion: item.platformVersion ?? "",
      browserName: item.browserName ?? "",
      web: !!item.capabilities.web,
      native: !!item.capabilities.native,
      enabled: item.enabled,
    });
    saveDevice.reset();
  }
  function editProvider(item: LabProvider) {
    setProviderId(item.id);
    setProvider({
      name: item.name,
      provider: item.provider,
      privateLocationId: item.privateLocationId ?? "",
      serverUrl: typeof item.config.serverUrl === "string" ? item.config.serverUrl : "",
      region: typeof item.config.region === "string" ? item.config.region : "us-west-1",
      projectName: typeof item.config.projectName === "string" ? item.config.projectName : "",
      buildName: typeof item.config.buildName === "string" ? item.config.buildName : "",
      username: "",
      accessKey: "",
      local: item.config.local === true,
      localIdentifier: typeof item.config.localIdentifier === "string" ? item.config.localIdentifier : "",
      enableBiometric: item.config.enableBiometric === true,
    });
    saveProvider.reset();
  }
  const runnerOptions = (
    <>
      <option value="">Hosted / provider connection</option>
      {locations.data?.map((location) => (
        <option key={location.id} value={location.id}>
          {location.name} · {location.status}
        </option>
      ))}
    </>
  );
  const [status, setStatus] = useState("All");
  const statusOf = (item: LabDevice) =>
    !item.enabled || item.status === "offline" ? "Offline" : item.status === "busy" ? "Busy" : "Available";
  const visible = status === "All" ? inventory : inventory.filter((item) => statusOf(item) === status);
  return (
    <div className="ex-workspace ex-lab">
      <header className="ex-head">
        <h1 className="font-display">Device Lab</h1>
        <Link to="/dashboard/devices" className="ex-link">
          <Icon name="browser" /> Browser emulation profiles
        </Link>
        <button type="button" onClick={() => setTab("wizard")} className={secondary}>
          <Icon name="mobile" />
          Connect a device
        </button>
        <button type="button" onClick={() => setTab("flows")} disabled={!canWrite} className={button}>
          <Icon name="plus" />
          Create native flow
        </button>
      </header>
      <nav aria-label="Device Lab sections" className="ex-tabs">
        {(
          [
            ["devices", "Devices & sessions"],
            ["apps", "App builds"],
            ["providers", "Providers"],
            ["studio", "Live Studio"],
            ["flows", "Native flow builder"],
            ["wizard", "Setup wizard"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === "devices" && !devices.isLoading && !devices.error && inventory.length > 0 && (
        <div className="ex-pills" role="group" aria-label="Device availability">
          {["All", "Available", "Busy", "Offline"].map((label) => (
            <button
              type="button"
              key={label}
              aria-pressed={status === label}
              data-tone={label === "Available" ? "green" : label === "Busy" ? "amber" : undefined}
              onClick={() => setStatus(label)}
            >
              {label === "Offline" ? "Offline / disabled" : label}
              <strong>
                {label === "All"
                  ? inventory.length
                  : inventory.filter((item) => statusOf(item) === label).length}
              </strong>
            </button>
          ))}
        </div>
      )}
      {!canRun && !canWrite && !admin && (
        <p className="rounded-xl border border-white/10 bg-white/[.025] px-4 py-3 text-xs text-slate-400">
          Read-only access. Ask your workspace owner for permission to use devices or edit flows.
        </p>
      )}
      <Failure error={devices.error || apps.error || providers.error || sessions.error} />
      {tab === "devices" && (
        <div className="ex-grid">
          <section className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-xl font-semibold text-white">Device inventory</h2>
              <button
                type="button"
                onClick={() => void refresh()}
                className="ex-button ex-small"
                disabled={devices.isFetching}
              >
                <Icon name="refresh" />
                Refresh inventory
              </button>
            </div>
            {devices.isLoading && (
              <p role="status" className="text-sm text-slate-400">
                Loading connected devices…
              </p>
            )}
            {!devices.isLoading && !devices.error && inventory.length === 0 && (
              <div className="ex-box ex-empty">
                <span className="ex-icon">
                  <Icon name="mobile" />
                </span>
                <strong>No devices connected yet</strong>
                <p>Connect a phone, emulator or simulator to a runner, or add a cloud provider.</p>
                <div className="ex-actions justify-center mt-2">
                  <button className="ex-button" type="button" onClick={() => setTab("wizard")}>
                    Start setup
                  </button>
                  <button className="ex-button" type="button" onClick={() => setTab("providers")}>
                    View providers
                  </button>
                </div>
              </div>
            )}
            {inventory.length > 0 && !visible.length && (
              <div className="ex-empty ex-box">
                <strong>No matching devices</strong>
                <button className="ex-button" type="button" onClick={() => setStatus("All")}>
                  Show all devices
                </button>
              </div>
            )}
            {visible.map((item) => {
              const session = activeSessions.find((entry) => entry.deviceId === item.id);
              return (
                <article key={item.id} className={panel}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                        {item.platform} · {item.kind}
                      </p>
                      <h3 className="mt-1 break-words font-semibold text-white">{item.name}</h3>
                      <p className="mt-2 text-xs text-slate-400">
                        {item.platformVersion || "OS version unknown"} · {item.driver}
                      </p>
                    </div>
                    <DeviceAvailability device={item} />
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2 text-[10px] text-slate-400">
                    {item.capabilities.web && (
                      <span className="rounded border border-white/10 px-2 py-1">
                        Mobile web{item.browserName ? ` · ${item.browserName}` : ""}
                      </span>
                    )}
                    {item.capabilities.native && (
                      <span className="rounded border border-cyan-400/15 px-2 py-1 text-cyan-300">
                        Native / hybrid
                      </span>
                    )}
                  </div>
                  <p className="mt-3 text-[11px] leading-5 text-slate-500">
                    {item.lastSeenAt
                      ? `Last seen ${new Date(item.lastSeenAt).toLocaleString()}`
                      : "Awaiting a connector inventory heartbeat."}
                    {item.leaseExpiresAt
                      ? ` Reserved until ${new Date(item.leaseExpiresAt).toLocaleTimeString()}.`
                      : ""}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {canRun && !session && (
                      <button
                        type="button"
                        onClick={() => reserve.mutate(item.id)}
                        disabled={!item.enabled || item.status !== "available" || reserve.isPending}
                        className={secondary}
                      >
                        Reserve {item.name}
                      </button>
                    )}
                    {session && (
                      <>
                        <span className="text-xs text-slate-500">
                          {session.runId
                            ? "Running an automated test"
                            : (session as typeof session & { kind?: string }).kind === "studio"
                              ? "Live Studio session"
                              : "Manual reservation"}{" "}
                          · until {new Date(session.expiresAt).toLocaleTimeString()}
                        </span>
                        {!session.runId &&
                          (session as typeof session & { kind?: string }).kind !== "studio" &&
                          canRun &&
                          (canReleaseOthers || session.userId === user?.id) && (
                            <button
                              type="button"
                              onClick={() => release.mutate(session.id)}
                              disabled={release.isPending}
                              className={secondary}
                            >
                              Release {item.name}
                            </button>
                          )}
                      </>
                    )}
                    {canRun && item.driver === "appium" && (
                      <button
                        type="button"
                        disabled={!item.enabled || item.status !== "available"}
                        onClick={() => {
                          setStudioDeviceId(item.id);
                          setTab("studio");
                        }}
                        className="text-xs text-cyan-300 disabled:opacity-40"
                      >
                        Inspect in Live Studio
                      </button>
                    )}
                    {admin && (
                      <>
                        <button
                          type="button"
                          onClick={() => editDevice(item)}
                          className="ml-auto text-xs text-cyan-300"
                        >
                          Edit device
                        </button>
                        <button
                          type="button"
                          onClick={() => removeDevice.mutate(item.id)}
                          disabled={item.status === "busy" || removeDevice.isPending}
                          className="text-xs text-slate-500 disabled:opacity-40"
                        >
                          Remove device
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
            {canRun && inventory.length > 0 && (
              <label className="flex max-w-xs items-center gap-3 text-xs text-slate-400">
                <span>Reservation minutes</span>
                <input
                  aria-label="Reservation minutes"
                  type="number"
                  min={1}
                  max={60}
                  value={reservationMinutes}
                  onChange={(event) => setReservationMinutes(Number(event.target.value))}
                  className={`${labInput} max-w-24`}
                />
              </label>
            )}
            <Failure error={reserve.error || release.error || removeDevice.error} />
          </section>
          {admin && (
            <section className={panel}>
              <h2 className="font-display text-xl font-semibold text-white">
                {deviceId ? "Edit device" : "Register a device"}
              </h2>
              <p className="mt-2 text-xs leading-5 text-slate-400">
                A runner must confirm availability after registration. After a lost lease, clean up the
                abandoned Appium session before re-enabling the device.
              </p>
              <form
                className="mt-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveDevice.mutate();
                }}
              >
                <fieldset disabled={saveDevice.isPending} className="min-w-0 space-y-3">
                  <Field label="Device name">
                    <input
                      required
                      maxLength={100}
                      value={device.name}
                      onChange={(event) => setDevice({ ...device, name: event.target.value })}
                      className={labInput}
                      placeholder="Pixel 8 / QA bench"
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Device platform">
                      <select
                        aria-label="Device platform"
                        value={device.platform}
                        onChange={(event) => {
                          const platform = event.target.value as DeviceDraft["platform"];
                          setDevice({
                            ...device,
                            platform,
                            browserName: platform === "ios" ? "Safari" : "Chrome",
                            kind:
                              platform === "ios" && device.kind === "emulator"
                                ? "simulator"
                                : platform === "android" && device.kind === "simulator"
                                  ? "emulator"
                                  : device.kind,
                            ...(platform === "ios" ? ({ driver: "appium", native: true } as const) : {}),
                          });
                        }}
                        className={labInput}
                      >
                        <option value="android">Android</option>
                        <option value="ios">iOS</option>
                      </select>
                    </Field>
                    <Field label="Device kind">
                      <select
                        aria-label="Device kind"
                        value={device.kind}
                        onChange={(event) => {
                          const kind = event.target.value as DeviceDraft["kind"];
                          setDevice({
                            ...device,
                            kind,
                            ...(kind === "cloud"
                              ? { privateLocationId: "", providerId: "", udid: "", driver: "appium" as const }
                              : device.kind === "cloud"
                                ? { providerId: "" }
                                : {}),
                            ...(kind === "simulator"
                              ? {
                                  platform: "ios" as const,
                                  browserName: "Safari",
                                  driver: "appium" as const,
                                  native: true,
                                }
                              : kind === "emulator"
                                ? { platform: "android" as const, browserName: "Chrome" }
                                : {}),
                          });
                        }}
                        className={labInput}
                      >
                        <option value="physical">Physical device</option>
                        <option value="emulator">Android emulator</option>
                        <option value="simulator">iOS simulator</option>
                        <option value="cloud">Cloud device</option>
                      </select>
                    </Field>
                  </div>
                  <Field label="Mobile driver">
                    <select
                      aria-label="Mobile driver"
                      value={device.driver}
                      onChange={(event) =>
                        setDevice({
                          ...device,
                          driver: event.target.value as DeviceDraft["driver"],
                          native: event.target.value !== "playwright-android",
                          ...(event.target.value === "playwright-android" ? { providerId: "" } : {}),
                        })
                      }
                      className={labInput}
                    >
                      <option value="appium">Appium · native / hybrid / web</option>
                      <option value="playwright-android">
                        Playwright Android · mobile web / supported gestures
                      </option>
                    </select>
                  </Field>
                  <Field label="Device provider">
                    <select
                      aria-label="Device provider"
                      disabled={device.driver === "playwright-android"}
                      required={device.driver === "appium"}
                      value={device.providerId}
                      onChange={(event) => setDevice({ ...device, providerId: event.target.value })}
                      className={labInput}
                    >
                      <option value="">
                        {device.kind === "cloud"
                          ? "Choose a cloud provider…"
                          : device.driver === "appium"
                            ? "Choose an Appium provider…"
                            : "Direct Android connector"}
                      </option>
                      {providers.data?.providers
                        .filter((item) =>
                          device.kind === "cloud" ? item.provider !== "appium" : item.provider === "appium",
                        )
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                    </select>
                  </Field>
                  <Field label="Device runner">
                    <select
                      aria-label="Device runner"
                      required={device.kind !== "cloud"}
                      disabled={device.kind === "cloud"}
                      value={device.privateLocationId}
                      onChange={(event) => setDevice({ ...device, privateLocationId: event.target.value })}
                      className={labInput}
                    >
                      {runnerOptions}
                    </select>
                  </Field>
                  <Field label="Device UDID / serial">
                    <input
                      required={device.kind !== "cloud" && !deviceId}
                      value={device.udid}
                      onChange={(event) => setDevice({ ...device, udid: event.target.value })}
                      className={labInput}
                      placeholder={
                        deviceId
                          ? "Leave blank to keep existing identifier"
                          : "ADB serial or simulator / device UDID"
                      }
                      autoComplete="off"
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="OS version">
                      <input
                        required
                        value={device.platformVersion}
                        onChange={(event) => setDevice({ ...device, platformVersion: event.target.value })}
                        className={labInput}
                        placeholder="e.g. 18.2"
                      />
                    </Field>
                    <Field label="Device browser">
                      <select
                        aria-label="Device browser"
                        value={device.browserName}
                        onChange={(event) => setDevice({ ...device, browserName: event.target.value })}
                        className={labInput}
                      >
                        <option value="Chrome">Chrome</option>
                        <option value="Safari">Safari</option>
                      </select>
                    </Field>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs text-slate-300">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={device.web}
                        onChange={(event) => setDevice({ ...device, web: event.target.checked })}
                      />
                      Mobile web support
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={device.native}
                        disabled={device.driver === "playwright-android"}
                        onChange={(event) => setDevice({ ...device, native: event.target.checked })}
                      />
                      Native app support
                    </label>
                    {deviceId && (
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={device.enabled}
                          onChange={(event) => setDevice({ ...device, enabled: event.target.checked })}
                        />
                        Enabled for runs
                      </label>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="submit"
                      disabled={!device.name.trim() || saveDevice.isPending}
                      className={button}
                    >
                      {saveDevice.isPending ? "Saving…" : deviceId ? "Save device" : "Register device"}
                    </button>
                    {deviceId && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeviceId(null);
                          setDevice(blankDevice);
                          saveDevice.reset();
                        }}
                        className={secondary}
                      >
                        Cancel device edit
                      </button>
                    )}
                  </div>
                </fieldset>
                <Failure error={saveDevice.error} />
              </form>
            </section>
          )}
        </div>
      )}
      {tab === "providers" && (
        <div className="ex-grid">
          <section className="space-y-4">
            <h2 className="font-display text-xl font-semibold text-white">Provider connections</h2>
            {providers.isLoading && (
              <p role="status" className="text-sm text-slate-400">
                Loading providers…
              </p>
            )}
            {providers.data?.providers.length === 0 && (
              <p className={`${panel} text-sm leading-6 text-slate-400`}>
                No providers configured. Add a local Appium server or cloud device provider. Credentials are
                encrypted and are never returned to this page.
              </p>
            )}
            {providers.data?.providers.map((item) => (
              <article key={item.id} className={panel}>
                <p className="font-mono text-[10px] uppercase tracking-wider text-cyan-300">{item.provider}</p>
                <h3 className="mt-2 font-semibold text-white">{item.name}</h3>
                <p className="mt-3 break-all text-xs text-slate-400">
                  {typeof item.config.serverUrl === "string"
                    ? item.config.serverUrl
                    : "Default provider endpoint"}
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  {item.hasCredentials ? "Encrypted credentials configured" : "No credentials configured"} ·{" "}
                  {item.privateLocationId ? "Private connector" : "Hosted connection"} ·{" "}
                  {item.enabled ? "Enabled" : "Awaiting verification"}
                </p>
                {admin && (
                  <div className="mt-4 flex gap-4">
                    <button type="button" onClick={() => editProvider(item)} className="text-xs text-cyan-300">
                      Edit provider
                    </button>
                    <button
                      type="button"
                      disabled={verifyProvider.isPending}
                      onClick={() => verifyProvider.mutate(item.id)}
                      className="text-xs text-cyan-300 disabled:opacity-40"
                    >
                      {verifyProvider.isPending && verifyProvider.variables === item.id
                        ? "Verifying…"
                        : "Verify connection"}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeProvider.mutate(item.id)}
                      disabled={removeProvider.isPending}
                      className="text-xs text-slate-500"
                    >
                      Remove provider
                    </button>
                  </div>
                )}
              </article>
            ))}
            <Failure error={removeProvider.error || verifyProvider.error} />
            {verifyProvider.data && (
              <p role="status" className="text-xs text-slate-300">
                {verifyProvider.data.message}
              </p>
            )}
          </section>
          {admin && (
            <section className={panel}>
              <h2 className="font-display text-xl font-semibold text-white">
                {providerId ? "Edit provider" : "Add a provider"}
              </h2>
              <form
                className="mt-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveProvider.mutate();
                }}
              >
                <fieldset disabled={saveProvider.isPending} className="min-w-0 space-y-3">
                  <Field label="Provider name">
                    <input
                      required
                      maxLength={100}
                      value={provider.name}
                      onChange={(event) => setProvider({ ...provider, name: event.target.value })}
                      className={labInput}
                      placeholder="QA Appium / cloud lab"
                    />
                  </Field>
                  <Field label="Provider type">
                    <select
                      aria-label="Provider type"
                      disabled={!!providerId}
                      value={provider.provider}
                      onChange={(event) =>
                        setProvider({
                          ...provider,
                          provider: event.target.value as ProviderDraft["provider"],
                          privateLocationId: "",
                          serverUrl: "",
                        })
                      }
                      className={labInput}
                    >
                      <option value="appium">Appium</option>
                      <option value="browserstack">BrowserStack</option>
                      <option value="saucelabs">Sauce Labs</option>
                    </select>
                  </Field>
                  {provider.provider === "appium" && (
                    <Field label="Provider server URL">
                      <input
                        type="url"
                        required={provider.provider === "appium"}
                        value={provider.serverUrl}
                        onChange={(event) => setProvider({ ...provider, serverUrl: event.target.value })}
                        className={labInput}
                        placeholder="http://127.0.0.1:4723"
                      />
                    </Field>
                  )}
                  {provider.provider === "saucelabs" && (
                    <Field label="Sauce Labs region">
                      <select
                        aria-label="Sauce Labs region"
                        value={provider.region}
                        onChange={(event) => setProvider({ ...provider, region: event.target.value })}
                        className={labInput}
                      >
                        <option value="us-west-1">US West</option>
                        <option value="eu-central-1">EU Central</option>
                      </select>
                    </Field>
                  )}
                  {provider.provider !== "appium" && (
                    <>
                      <Field label="Provider project name">
                        <input
                          maxLength={150}
                          value={provider.projectName}
                          onChange={(event) => setProvider({ ...provider, projectName: event.target.value })}
                          className={labInput}
                        />
                      </Field>
                      <Field label="Provider build name">
                        <input
                          maxLength={150}
                          value={provider.buildName}
                          onChange={(event) => setProvider({ ...provider, buildName: event.target.value })}
                          className={labInput}
                        />
                      </Field>
                    </>
                  )}
                  {provider.provider === "browserstack" && (
                    <>
                      <label className="flex gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={provider.local}
                          onChange={(e) => setProvider({ ...provider, local: e.target.checked })}
                        />
                        Use BrowserStack Local
                      </label>
                      {provider.local && (
                        <Field label="Mobile Local identifier">
                          <input
                            aria-label="Mobile Local identifier"
                            required
                            value={provider.localIdentifier}
                            onChange={(e) => setProvider({ ...provider, localIdentifier: e.target.value })}
                            className={labInput}
                          />
                        </Field>
                      )}
                      <label className="flex gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={provider.enableBiometric}
                          onChange={(e) => setProvider({ ...provider, enableBiometric: e.target.checked })}
                        />
                        Enable biometric instrumentation for native apps
                      </label>
                      <p className="text-[11px] leading-5 text-slate-500">
                        Requires a supported BrowserStack plan and re-uploaded instrumented app. Local uses an
                        existing binary connection with the exact identifier; saving does not start a tunnel.
                      </p>
                    </>
                  )}
                  <Field label="Provider runner">
                    <select
                      aria-label="Provider runner"
                      required={provider.provider === "appium"}
                      disabled={!!providerId || provider.provider !== "appium"}
                      value={provider.privateLocationId}
                      onChange={(event) => setProvider({ ...provider, privateLocationId: event.target.value })}
                      className={labInput}
                    >
                      {runnerOptions}
                    </select>
                  </Field>
                  <Field label="Provider username">
                    <input
                      required={!!provider.accessKey || (!providerId && provider.provider !== "appium")}
                      autoComplete="off"
                      value={provider.username}
                      onChange={(event) => setProvider({ ...provider, username: event.target.value })}
                      className={labInput}
                      placeholder={providerId ? "Leave blank to keep credentials" : "Optional"}
                    />
                  </Field>
                  <Field label="Provider access key">
                    <input
                      required={!!provider.username || (!providerId && provider.provider !== "appium")}
                      type="password"
                      autoComplete="new-password"
                      value={provider.accessKey}
                      onChange={(event) => setProvider({ ...provider, accessKey: event.target.value })}
                      className={labInput}
                      placeholder={providerId ? "Leave blank to keep credentials" : "Optional"}
                    />
                  </Field>
                  <p className="text-xs leading-5 text-slate-500">
                    Credentials are encrypted at rest. Use a private runner for local Appium servers. Verify the
                    connection after saving to enable it. Saving a connection does not create a paid provider
                    session.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="submit"
                      disabled={!provider.name.trim() || saveProvider.isPending}
                      className={button}
                    >
                      {saveProvider.isPending ? "Saving…" : providerId ? "Save provider" : "Add provider"}
                    </button>
                    {providerId && (
                      <button
                        type="button"
                        onClick={() => {
                          setProviderId(null);
                          setProvider(blankProvider);
                          saveProvider.reset();
                        }}
                        className={secondary}
                      >
                        Cancel provider edit
                      </button>
                    )}
                  </div>
                </fieldset>
                <Failure error={saveProvider.error} />
              </form>
            </section>
          )}
        </div>
      )}
      {tab === "apps" && (
        <div id="app-builds" className="ex-grid scroll-mt-8">
          <section className="space-y-4">
            <h2 className="font-display text-xl font-semibold text-white">App builds</h2>
            <p className="text-xs leading-5 text-slate-400">
              Use an APK for Android, a signed IPA for physical iOS devices, and an .app.zip compiled for the
              iOS simulator. Cloud provider references are also supported.
            </p>
            {apps.isLoading && (
              <p role="status" className="text-sm text-slate-400">
                Loading app builds…
              </p>
            )}
            {apps.data?.apps.length === 0 && (
              <p className={`${panel} text-sm text-slate-400`}>
                No app builds yet. Upload a build or register an existing provider app reference.
              </p>
            )}
            {apps.data?.apps.map((app) => (
              <AppCard
                key={app.id}
                app={app}
                admin={admin}
                pending={removeApp.isPending}
                onRemove={() => removeApp.mutate(app.id)}
              />
            ))}
            <Failure error={removeApp.error} />
          </section>
          {admin && (
            <section className={panel}>
              <h2 className="font-display text-xl font-semibold text-white">Add an app build</h2>
              <form
                className="mt-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  upload.mutate();
                }}
              >
                <fieldset disabled={upload.isPending} className="min-w-0 space-y-3">
                  <Field label="App build name">
                    <input
                      required
                      maxLength={200}
                      value={appName}
                      onChange={(event) => setAppName(event.target.value)}
                      className={labInput}
                      placeholder="Storefront 2.4 / release candidate"
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="App platform">
                      <select
                        aria-label="App platform"
                        value={appPlatform}
                        onChange={(event) => setAppPlatform(event.target.value as "android" | "ios")}
                        className={labInput}
                      >
                        <option value="android">Android</option>
                        <option value="ios">iOS</option>
                      </select>
                    </Field>
                    <Field label="App source">
                      <select
                        aria-label="App source"
                        value={appSource}
                        onChange={(event) =>
                          setAppSource(event.target.value as "file" | "remote" | "installed")
                        }
                        className={labInput}
                      >
                        <option value="file">Upload file</option>
                        <option value="remote">Provider reference</option>
                        <option value="installed">Already installed</option>
                      </select>
                    </Field>
                  </div>
                  {appSource === "file" ? (
                    <Field label="App build file">
                      <input
                        aria-label="App build file"
                        key={fileKey}
                        required
                        type="file"
                        accept={appPlatform === "android" ? ".apk" : ".ipa,.zip"}
                        onChange={(event) => setAppFile(event.target.files?.[0] ?? null)}
                        className={labInput}
                      />
                      <span className="block text-[11px] leading-5 text-slate-500">
                        200 MB maximum. Use a provider app reference for larger builds. The selected device must
                        match the build platform and architecture.
                      </span>
                    </Field>
                  ) : appSource === "remote" ? (
                    <Field label="Provider app reference">
                      <input
                        required
                        value={remoteRef}
                        onChange={(event) => setRemoteRef(event.target.value)}
                        className={labInput}
                        placeholder="bs://app-id or storage:filename=app.zip"
                      />
                    </Field>
                  ) : (
                    <p className="text-xs leading-5 text-slate-400">
                      Register an app already installed on your device. Supply its Android package or iOS bundle
                      ID below.
                    </p>
                  )}
                  {appPlatform === "android" ? (
                    <Field label="Android app package">
                      <input
                        required={appSource === "installed"}
                        value={appPackage}
                        onChange={(event) => setAppPackage(event.target.value)}
                        className={labInput}
                        placeholder="com.example.storefront"
                      />
                    </Field>
                  ) : (
                    <Field label="iOS bundle ID">
                      <input
                        required={appSource === "installed"}
                        value={bundleId}
                        onChange={(event) => setBundleId(event.target.value)}
                        className={labInput}
                        placeholder="com.example.storefront"
                      />
                    </Field>
                  )}
                  <button
                    type="submit"
                    disabled={
                      !appName.trim() ||
                      upload.isPending ||
                      (appSource === "file"
                        ? !appFile
                        : appSource === "remote"
                          ? !remoteRef.trim()
                          : !(appPlatform === "android" ? appPackage.trim() : bundleId.trim()))
                    }
                    className={button}
                  >
                    {upload.isPending ? "Saving build…" : "Add app build"}
                  </button>
                </fieldset>
                <Failure error={upload.error} />
              </form>
            </section>
          )}
        </div>
      )}
      {tab === "wizard" && (
        <Suspense
          fallback={
            <p role="status" className="text-sm text-slate-400">
              Loading device setup…
            </p>
          }
        >
          <DeviceSetupWizard
            onSection={setTab}
            onStudio={(id) => {
              setStudioDeviceId(id);
              setTab("studio");
            }}
          />
        </Suspense>
      )}
      {tab === "studio" && (
        <Suspense
          fallback={
            <p role="status" className="text-sm text-slate-400">
              Loading Live Studio…
            </p>
          }
        >
          <LiveDeviceStudio initialDeviceId={studioDeviceId} />
        </Suspense>
      )}
      {tab === "flows" && (
        <Suspense
          fallback={
            <p role="status" className="text-sm text-slate-400">
              Loading native flow builder…
            </p>
          }
        >
          <NativeFlowBuilder editable={canWrite} />
        </Suspense>
      )}
      <details id="setup" className="ex-box mt-5">
        <summary className="font-semibold">Connect the lab to your runner</summary>
        <div className="mt-4 grid gap-5 text-xs leading-6 text-slate-400 md:grid-cols-3">
          <div>
            <h3 className="mb-1 font-semibold text-slate-200">1 · Prepare a device</h3>
            <p>
              Enable USB debugging and authorize ADB for Android. Boot an emulator, or prepare Xcode and an iOS
              simulator / signed physical device. Appium requires its matching platform driver.
            </p>
          </div>
          <div>
            <h3 className="mb-1 font-semibold text-slate-200">2 · Connect a location</h3>
            <p>
              Enable mobile inventory with TESTIMPRINT_MOBILE_ENABLED=1 on the private connector. For Appium,
              set TESTIMPRINT_APPIUM_URL to its endpoint. The connector publishes discovered inventory and
              heartbeats. Cloud devices use provider credentials and inventory.
            </p>
            <Link to="/dashboard/locations" className="text-cyan-300">
              Manage private locations ↗
            </Link>
          </div>
          <div>
            <h3 className="mb-1 font-semibold text-slate-200">3 · Choose the execution target</h3>
            <p>
              Open a flow or suite, choose Device Lab, then select mobile web or a compatible app build. Devices
              are leased exclusively. Manual reservations must be released before an automated run.
            </p>
            <button type="button" onClick={() => setTab("apps")} className="text-cyan-300">
              Read app build guidance ↗
            </button>
          </div>
        </div>
        <p className="mt-5 border-t border-white/10 pt-4 text-[11px] leading-5 text-slate-500">
          Playwright Android supports mobile web and supported touch gestures. Native iOS, Android, and hybrid
          app execution use Appium. Browser profiles remain available for emulated browser testing.
        </p>
      </details>
    </div>
  );
}

function AppCard({
  app,
  admin,
  pending,
  onRemove,
}: {
  app: LabApp;
  admin: boolean;
  pending: boolean;
  onRemove: () => void;
}) {
  return (
    <article className={panel}>
      <p className="font-mono text-[10px] uppercase tracking-wider text-cyan-300">
        {app.platform} ·{" "}
        {app.fileName ? "Uploaded build" : app.remoteRef ? "Provider reference" : "Preinstalled app"}
      </p>
      <h3 className="mt-2 break-words font-semibold text-white">{app.name}</h3>
      <p className="mt-3 break-all font-mono text-xs text-slate-400">
        {app.fileName || app.remoteRef || "Registered app build"}
      </p>
      {(app.appPackage || app.bundleId) && (
        <p className="mt-2 break-all text-xs text-slate-500">{app.appPackage || app.bundleId}</p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="text-[11px] text-slate-500">Added {new Date(app.createdAt).toLocaleDateString()}</span>
        {admin && (
          <button
            type="button"
            disabled={pending}
            onClick={onRemove}
            className="text-xs text-slate-500 disabled:opacity-40"
          >
            Remove app build
          </button>
        )}
      </div>
    </article>
  );
}
