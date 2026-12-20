import { ItemProject, ProjectBadge } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { fetchJson } from "@/lib/fetch-json";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import Icon from "./navbar/Icon";
import "./case-library/workspace.css";
import type { PrivateLocationSummary } from "@/lib/types";
import { useQuery } from "@tanstack/react-query";
import { useHostedRunner } from "./HostedUsage";
import { useAuth } from "@/lib/auth";
import { labAppsQuery, labDevicesQuery, mobileTargetError } from "@/lib/device-lab-api";
import { BrowserCloudMatrixPicker } from "./browser-cloud/BrowserCloudSettings";
import { ManagedDataPicker, type ManagedDataSelection } from "./test-data/ManagedDataPicker";
import MobileMatrixEditor, { type SuiteMobileProfile } from "./device-lab/MobileMatrixEditor";
import { LaunchSettings, LaunchSummary, launchInput, launchLabel, managedDataSummary } from "./run-launch/LaunchSetup";
import SuiteCases, { type SuiteMembership } from "./sync/SuiteCases";

type FlowRef = { id: string; projectId?: string | null; name: string; source: string; stepCount: number };
type RunRef = {
  id: string;
  status: string;
  flowName: string;
  flow?: { name: string };
  duration: number | null;
  createdAt: string;
};
type SuiteScheduleRef = {
  id: string;
  name: string | null;
  active: boolean;
  targetUrl: string;
  environment: string;
  browser: string;
  intervalMinutes: number;
  nextRunAt: string;
  lastRunAt: string | null;
  webhookUrl: string | null;
  privateLocationId: string | null;
  createdAt: string;
};

type Props = {
  suite: SuiteMembership & {
    projectId?: string | null;
    id: string;
    name: string;
    description: string | null;
    createdAt: string;
    flows: FlowRef[];
    suiteFlows?: Array<{ flow: FlowRef }>;
    runs: RunRef[];
    schedules?: SuiteScheduleRef[];
  };
  availableFlows: FlowRef[];
  locations: PrivateLocationSummary[];
};

type ExecutionProfile = SuiteMobileProfile & {
  browserCloudTargetIds:string[];
  browsers: Array<"chromium" | "firefox" | "webkit">;
  environmentIds: string[];
  deviceProfileIds: string[];
  datasetId: string | null;
  retryLimit: number;
  quarantineFlaky: boolean;
  accessibility: boolean;
  performance: boolean;
  parameters: Record<string, unknown>;
  maxRuns: number;
};

type MatrixEnvironment = { id: string; name: string; baseUrl: string };
type MatrixDataSet = { id: string; name: string; rowCount: number };
type MatrixDeviceProfile = { id: string; name: string; config: Record<string, unknown> | string };

function suiteManagedData(parameters: Record<string, unknown>): ManagedDataSelection {
  const flags = parameters.__testimprint && typeof parameters.__testimprint === "object" && !Array.isArray(parameters.__testimprint) ? parameters.__testimprint as Record<string, unknown> : {};
  const selection = flags.managedData && typeof flags.managedData === "object" ? flags.managedData as Partial<ManagedDataSelection> : {};
  return { factoryIds: Array.isArray(selection.factoryIds) ? selection.factoryIds : [], accountPoolIds: Array.isArray(selection.accountPoolIds) ? selection.accountPoolIds : [], sessionProfileId: typeof selection.sessionProfileId === "string" ? selection.sessionProfileId : undefined };
}

const STATUS_STYLES: Record<string, string> = {
  passed: "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20",
  failed: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
  running: "bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 animate-pulse",
  pending: "bg-white/5 text-slate-400 border border-white/10",
  error: "bg-rose-500/10 text-rose-400 border border-rose-500/20",
};

function formatInterval(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days}d`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours}h`;
  }
  return `${minutes}m`;
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

export default function SuiteDetailClient({
  suite,
  availableFlows: initialAvail,
  locations,
}: Props) {
  const { user } = useAuth();
  const runner = useHostedRunner();
  const workspace = user?.activeWorkspace;
  const editable = can(workspace, "suites:write");
  const canRecord = editable && can(workspace, "flows:write");
  const canSaveProfile = editable && can(workspace, "quality:manage");
  const canRun = can(workspace, "runs:execute");
  const canManageSchedules = can(workspace, "schedules:manage");
  const canSchedule = canManageSchedules && canRun;
  const initialFlows = suite.suiteFlows?.map((suiteFlow) => suiteFlow.flow) || suite.flows || [];
  const suiteFlowIds = new Set(initialFlows.map((f: FlowRef) => f.id));
  const trulyAvailable = (initialAvail || []).filter(f => !suiteFlowIds.has(f.id));

  const [flows, setFlows] = useState<FlowRef[]>(initialFlows);
  const [available, setAvailable] = useState(trulyAvailable);
  const runs = suite.runs || [];
  const [schedules, setSchedules] = useState<SuiteScheduleRef[]>(suite.schedules || []);
  const [selectedFlowId, setSelectedFlowId] = useState("");
  const [recorder, setRecorder] = useState<"idle" | "opening" | "prompted" | "refreshing" | "updated">("idle");
  const [recorderError, setRecorderError] = useState("");
  const [runUrl, setRunUrl] = useState("");
  const [runLocationId, setRunLocationId] = useState("cloud");
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleTargetUrl, setScheduleTargetUrl] = useState("");
  const [scheduleIntervalMinutes, setScheduleIntervalMinutes] = useState("60");
  const [scheduleWebhookUrl, setScheduleWebhookUrl] = useState("");
  const [scheduleLocationId, setScheduleLocationId] = useState("cloud");
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [executionProfile, setExecutionProfile] = useState<ExecutionProfile>({
    browsers: ["chromium"],
    environmentIds: [],
    deviceProfileIds: [],
    browserCloudTargetIds:[],
    datasetId: null,
    retryLimit: 0,
    quarantineFlaky: false,
    accessibility: false,
    performance: false,
    parameters: {},
    maxRuns: 250,
  });
  const [matrixEnvironments, setMatrixEnvironments] = useState<MatrixEnvironment[]>([]);
  const [matrixDataSets, setMatrixDataSets] = useState<MatrixDataSet[]>([]);
  const [matrixDeviceProfiles, setMatrixDeviceProfiles] = useState<MatrixDeviceProfile[]>([]);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [matrixTarget, setMatrixTarget] = useState<"browser" | "device">("browser");
  const [savedMobileMatrix, setSavedMobileMatrix] = useState<{ enabled: boolean; mode: "web" | "native" }>({ enabled: false, mode: "web" });
  const labDevices = useQuery(labDevicesQuery());
  const labApps = useQuery(labAppsQuery());
  const activeLocations = locations.filter((location) => location.active && location.id !== runner.data?.managedLocationId);
  const locationNameById = new Map(locations.map((location) => [location.id, location.name]));
  const nativeMatrix = matrixTarget === "device" && executionProfile.mobileMode === "native";
  const selectedMatrixEnvironments = executionProfile.environmentIds.map((id) => matrixEnvironments.find((item) => item.id === id)?.name ?? "Unavailable environment");
  const selectedMatrixDevices = executionProfile.mobileDeviceIds?.map((id) => labDevices.data?.devices.find((item) => item.id === id)?.name ?? "Unavailable device") ?? [];
  const selectedMatrixApp = labApps.data?.apps.find((item) => item.id === executionProfile.appBuildId);
  const selectedMatrixDataSet = matrixDataSets.find((item) => item.id === executionProfile.datasetId);
  const matrixEmulationCount = executionProfile.deviceProfileIds.length || 1;
  const matrixExecutionSummary = matrixTarget === "device"
    ? selectedMatrixDevices.length ? selectedMatrixDevices.join(", ") + " · " + (executionProfile.mobileMode === "native" ? "native app" : "mobile web") : "Choose at least one Device Lab target"
    : executionProfile.browserCloudTargetIds.length ? executionProfile.browserCloudTargetIds.length + " BrowserStack target(s) · " + matrixEmulationCount + " emulation profile(s)" : executionProfile.browsers.join(", ") + " · " + (runLocationId === "cloud" ? runner.label : locationNameById.get(runLocationId) ?? "Selected private runner") + " · " + matrixEmulationCount + " emulation profile(s)";

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetch(`/api/quality/suites/${suite.id}/execution`, { signal: controller.signal }).then((response) => response.json()),
      fetch("/api/environments", { signal: controller.signal }).then((response) => response.json()),
      fetch("/api/quality/datasets", { signal: controller.signal }).then((response) => response.json()),
      fetch("/api/device-profiles", { signal: controller.signal }).then((response) => response.json()),
    ]).then(([profile, environments, dataSets, deviceProfiles]) => {
      if (profile?.config && Object.keys(profile.config).length > 0) {
        setExecutionProfile((current) => ({ ...current, ...profile.config }));
        setMatrixTarget(profile.config.mobileDeviceIds?.length ? "device" : "browser");
        setSavedMobileMatrix({ enabled: !!profile.config.mobileDeviceIds?.length, mode: profile.config.mobileMode === "native" ? "native" : "web" });
      }
      if (Array.isArray(environments)) setMatrixEnvironments(environments);
      if (Array.isArray(dataSets)) setMatrixDataSets(dataSets);
      if (Array.isArray(deviceProfiles)) setMatrixDeviceProfiles(deviceProfiles);
      else if (Array.isArray(deviceProfiles?.profiles)) setMatrixDeviceProfiles(deviceProfiles.profiles);
      setProfileLoaded(true);
    }).catch(() => { if (!controller.signal.aborted) { setError("Could not load the execution matrix. Refresh this page before editing or running the suite."); } });
    return () => controller.abort();
  }, [suite.id]);

  async function saveExecutionProfile() {
    setSavingProfile(true);
    setProfileSaved(false);
    setError("");
    try {
      const response = await fetch(`/api/quality/suites/${suite.id}/execution`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...executionProfile, ...(matrixTarget === "device" ? { browsers: [], deviceProfileIds: [],browserCloudTargetIds:[] } : { mobileDeviceIds: [], appBuildId: undefined, mobileOptions: undefined, mobileMode: undefined }) }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "Failed to save execution profile");
      setProfileSaved(true);
      setSavedMobileMatrix({ enabled: matrixTarget === "device", mode: executionProfile.mobileMode ?? "web" });
      return true;
    } catch (profileError) {
      setError(profileError instanceof Error ? profileError.message : "Failed to save execution profile");
      return false;
    } finally {
      setSavingProfile(false);
    }
  }

  async function addFlow() {
    if (!selectedFlowId) return;
    setError("");
    const res = await fetch(`/api/suites/${suite.id}/flows`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flowIds: [selectedFlowId] }),
    });
    if (!res.ok) { setError("Failed to add flow"); return; }
    const added = available.find((f) => f.id === selectedFlowId);
    if (added) {
      setFlows((prev) => [...prev, added]);
      setAvailable((prev) => prev.filter((f) => f.id !== selectedFlowId));
    }
    setSelectedFlowId("");
  }

  async function removeFlow(flowId: string) {
    const res = await fetch(`/api/suites/${suite.id}/flows/${flowId}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) return;
    const removed = flows.find((f) => f.id === flowId);
    setFlows((prev) => prev.filter((f) => f.id !== flowId));
    if (removed) setAvailable((prev) => [...prev, removed]);
  }

  function executionTargetError(url: string): string | null {
    const native = matrixTarget === "device" && executionProfile.mobileMode === "native";
    if (!native && !url.trim() && executionProfile.environmentIds.length === 0) return "Target URL or a matrix environment is required";
    if (matrixTarget === "device") {
      if (!executionProfile.mobileDeviceIds?.length) return "Choose at least one Device Lab target.";
      for (const mobileDeviceId of executionProfile.mobileDeviceIds) {
        const message = mobileTargetError({ target: "device", mobileDeviceId, mobileMode: executionProfile.mobileMode ?? "web", appBuildId: executionProfile.appBuildId ?? "", mobileOptions: executionProfile.mobileOptions ?? {} }, labDevices.data?.devices ?? [], labApps.data?.apps ?? []);
        if (message) return message;
      }
    }
    return null;
  }

  async function runSuite() {
    const message = executionTargetError(runUrl);
    if (message) { setError(message); return; }
    setRunning(true);
    setError("");
    try {
      if (canSaveProfile && !await saveExecutionProfile()) { setRunning(false); return; }
      const res = await fetch(`/api/suites/${suite.id}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetUrl: runUrl.trim(),
          ...(matrixTarget === "browser" && !executionProfile.browserCloudTargetIds.length && runLocationId !== "cloud" ? { locationId: runLocationId } : {}),
        }),
      });
      if (!res.ok) { const d = await res.json(); setError(d.error || "Failed"); setRunning(false); return; }
      window.location.href = "/dashboard/runs";
    } catch { setError("Network error"); setRunning(false); }
  }

  async function createSchedule() {
    const message = executionTargetError(scheduleTargetUrl);
    if (message) { setError(message); return; }
    const intervalMinutes = Number.parseInt(scheduleIntervalMinutes, 10);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5) {
      setError("Schedule interval must be at least 5 minutes");
      return;
    }

    setSavingSchedule(true);
    setError("");
    try {
      if (canSaveProfile && !await saveExecutionProfile()) return;
      const res = await fetch(`/api/suites/${suite.id}/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: scheduleName.trim() || null,
          targetUrl: scheduleTargetUrl.trim() || undefined,
          intervalMinutes,
          webhookUrl: scheduleWebhookUrl.trim() || null,
          ...(matrixTarget === "browser" && !executionProfile.browserCloudTargetIds.length && scheduleLocationId !== "cloud"
            ? { locationId: scheduleLocationId }
            : {}),
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || "Failed to create schedule");
        setSavingSchedule(false);
        return;
      }

      const created = (await res.json()) as SuiteScheduleRef;
      setSchedules((prev) => [created, ...prev]);
      setScheduleName("");
      setScheduleWebhookUrl("");
    } catch {
      setError("Network error");
    } finally {
      setSavingSchedule(false);
    }
  }

  async function toggleSchedule(scheduleId: string, active: boolean) {
    setError("");
    const res = await fetch(`/api/suites/${suite.id}/schedules/${scheduleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.error || "Failed to update schedule");
      return;
    }
    const updated = (await res.json()) as SuiteScheduleRef;
    setSchedules((prev) => prev.map((s) => (s.id === scheduleId ? updated : s)));
  }

  async function removeSchedule(scheduleId: string) {
    setError("");
    const res = await fetch(`/api/suites/${suite.id}/schedules/${scheduleId}`, {
      method: "DELETE",
    });
    if (!res.ok && res.status !== 204) {
      const d = await res.json().catch(() => ({}));
      setError(d.error || "Failed to delete schedule");
      return;
    }
    setSchedules((prev) => prev.filter((s) => s.id !== scheduleId));
  }

  async function deleteSuite() {
    setDeleting(true);
    const res = await fetch(`/api/suites/${suite.id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) { setError("Failed to delete"); setDeleting(false); return; }
    window.location.href = "/dashboard/suites";
  }

  async function launchDesktopRecorder() {
    if (!user || !workspace || !canRecord) return;
    setRecorder("opening");
    setRecorderError("");
    try {
      const res = await fetch("/api/auth/desktop-handoff", {
        method: "POST",
        headers: {
          "Content-Type": "application/json", "X-Workspace": workspace.id,
          ...(runner.hosted ? { "X-Recorder-User": user.id } : {}),
        },
        body: JSON.stringify({ suiteId: suite.id }),
      });
      if (!res.ok) {
        setRecorder("idle");
        setRecorderError(res.status === 401 ? "Sign in again to connect the recorder."
          : res.status === 403 && runner.hosted ? "Sign in with your password or personal Google account and check that you can edit suites and flows."
          : res.status === 404 || res.status === 409 ? "Reopen this suite in the correct workspace."
          : "Could not connect the recorder. Try again in a moment.");
        return;
      }
      const { code } = await res.json();
      if (typeof code !== "string" || !code.startsWith("qvh_")) throw new Error();
      const platformUrl = window.location.origin;
      const url = runner.hosted ? (executionProfile.environmentIds.length ? "" : runUrl.trim()) : runUrl || platformUrl;
      // Never persist a single-use code in component state or the rendered page.
      const launch = document.createElement("a");
      launch.href = "testimprint://record?" + new URLSearchParams({ url, suiteId: suite.id, platformUrl, code });
      launch.rel = "noreferrer";
      launch.click();
      setRecorder("prompted");
    } catch {
      setRecorder("idle");
      setRecorderError("Could not open TestImprint Recorder. Check your connection and installation, then try again.");
    }
  }

  async function refreshRecordedFlows() {
    if (!workspace) return;
    setRecorder("refreshing");
    setRecorderError("");
    try {
      const updated = await fetchJson<Props["suite"]>(`/api/suites/${suite.id}`, { headers: { "X-Workspace": workspace.id } });
      const next = updated.suiteFlows?.map(({ flow }) => flow) ?? updated.flows;
      const ids = new Set(next.map(flow => flow.id));
      setFlows(next);
      setAvailable(current => current.filter(flow => !ids.has(flow.id)));
      setSelectedFlowId(id => ids.has(id) ? "" : id);
      setRecorder("updated");
    } catch {
      setRecorderError("Could not refresh the flows. Check your workspace and try again.");
      setRecorder("prompted");
    }
  }

  return (
    <>

        <div className="tl-workspace tl-detail">
          <header className="tl-header">
            <h1 className="font-display">{suite.name}</h1>
            <ItemProject kind="suiteIds" item={suite} />
            <Link className="tl-btn" to="/dashboard/runs" search={{suiteId:suite.id, days:"all"}}><Icon name="run"/>Run history</Link>
            {suite.description && <p className="tl-subtitle">{suite.description}</p>}
          </header>
          <nav className="tl-jumps" aria-label="Suite sections">
            <a href="#suite-execution"><Icon name="run"/>Run setup</a>
            <a href="#suite-cases"><Icon name="case"/>Manual test cases</a>
            <a href="#suite-flows"><Icon name="suite"/>Flows <b>{flows.length}</b></a>
            <a href="#suite-schedules"><Icon name="refresh"/>Schedules <b>{schedules.length}</b></a>
          </nav>
          {error && <p role="alert" className="tl-error">{error}</p>}
          <div className="tl-detail-grid">
            <div className="tl-stack">
            {/* Run suite */}
            <section aria-labelledby="suite-run-setup-title" id="suite-execution" className="panel tl-run space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h2 id="suite-run-setup-title" className="font-display text-xl font-bold text-white">Run suite</h2><p className="mt-2 text-sm leading-6 text-slate-400">Select the targets and data for this run.</p></div>
                <button type="button" onClick={saveExecutionProfile} disabled={!canSaveProfile || !profileLoaded || savingProfile || (matrixTarget === "browser" ? executionProfile.browsers.length === 0 : !executionProfile.mobileDeviceIds?.length)} className="rounded-lg border border-white/15 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-40">{savingProfile ? "Saving…" : profileSaved ? "Saved" : "Save profile"}</button>
              </div>
              <fieldset disabled={(!canRun && !canSaveProfile) || !profileLoaded || savingProfile} className="min-w-0 space-y-4">
                <fieldset className="min-w-0 rounded-xl border border-white/10 bg-[var(--workspace-input,#10151d)] p-4">
                  <legend className="px-1 text-sm font-semibold text-slate-100">Environments</legend>
                  <p className="mb-3 text-xs leading-5 text-slate-400">{nativeMatrix ? "Select variables environments for native inputs and API steps, or leave them unchecked." : "Select saved environments, or leave them unchecked to use one ad-hoc target URL."}</p>
                  <fieldset disabled={!canSaveProfile} className="grid max-h-40 min-w-0 gap-2 overflow-auto sm:grid-cols-2">{matrixEnvironments.map((environment) => <label key={environment.id} className="flex min-w-0 items-start gap-2 rounded-lg border border-white/10 p-3 text-xs text-slate-300"><input type="checkbox" checked={executionProfile.environmentIds.includes(environment.id)} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, environmentIds: event.target.checked ? [...current.environmentIds, environment.id] : current.environmentIds.filter((id) => id !== environment.id) })); }} className="mt-0.5 accent-cyan-400" /><span className="min-w-0"><span className="block font-medium">{environment.name}</span><span className="mt-1 block break-all text-[11px] leading-4 text-slate-400">{environment.baseUrl}</span></span></label>)}</fieldset>
                  {profileLoaded && matrixEnvironments.length === 0 && <p className="text-xs text-slate-400">No saved environments. Use an ad-hoc URL below.</p>}
                  {!nativeMatrix && <div className="mt-4"><label htmlFor="suite-run-url" className={launchLabel}>Suite target URL</label><input id="suite-run-url" aria-label="Suite target URL" disabled={!canRun || executionProfile.environmentIds.length > 0} type="url" value={runUrl} onChange={(event) => setRunUrl(event.target.value)} placeholder="https://staging.example.com" className={launchInput} />{executionProfile.environmentIds.length > 0 && <p className="mt-2 text-xs leading-5 text-slate-400">Target URLs come from the selected environments. The ad-hoc URL is kept for when you clear that selection.</p>}</div>}
                  {nativeMatrix && <p className="mt-3 text-xs leading-5 text-slate-400">Native app runs do not require a target URL.</p>}
                </fieldset>
                {!runner.hosted && <MobileMatrixEditor value={executionProfile} target={matrixTarget} onTargetChange={(target) => { setMatrixTarget(target); setProfileSaved(false); if (target === "browser") setExecutionProfile((current) => ({ ...current, browsers: current.browsers.length ? current.browsers : ["chromium"] })); }} onChange={(patch) => { setExecutionProfile((current) => ({ ...current, ...patch })); setProfileSaved(false); }} disabled={!canSaveProfile || !profileLoaded || savingProfile} />}
                {matrixTarget === "browser" && <LaunchSettings title="Browser & runner matrix" description={executionProfile.browserCloudTargetIds.length ? executionProfile.browserCloudTargetIds.length + " BrowserStack target(s) selected." : executionProfile.browsers.join(", ") + " · " + matrixEmulationCount + " emulation profile(s) · " + (runLocationId === "cloud" ? runner.label : locationNameById.get(runLocationId) ?? "Private runner")}>
                  {!runner.hosted && <BrowserCloudMatrixPicker value={executionProfile.browserCloudTargetIds} onChange={(value) => { setExecutionProfile((current) => ({ ...current, browserCloudTargetIds: value })); if (value.length) { setRunLocationId("cloud"); setScheduleLocationId("cloud"); } setProfileSaved(false); }} disabled={!canSaveProfile || !profileLoaded || savingProfile} />}
                  {!executionProfile.browserCloudTargetIds.length ? <>
                    <fieldset disabled={!canSaveProfile}><legend className={launchLabel}>Browsers</legend><div className="flex flex-wrap gap-2">{(["chromium", "firefox", "webkit"] as const).filter(browser => !runner.hosted || browser === "chromium").map((browser) => <label key={browser} className="flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2.5 text-xs text-slate-200"><input type="checkbox" checked={executionProfile.browsers.includes(browser)} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, browsers: event.target.checked ? [...current.browsers, browser] : current.browsers.filter((item) => item !== browser) })); }} className="accent-cyan-400" />{browser}</label>)}</div></fieldset>
                    <div><label htmlFor="suite-run-location" className={launchLabel}>Suite run execution location</label><select id="suite-run-location" disabled={!canRun} value={runLocationId} onChange={(event) => setRunLocationId(event.target.value)} className={launchInput} aria-label="Suite run execution location"><option value="cloud" disabled={!runner.canDefault}>{runner.label}</option>{activeLocations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select>{!runner.hosted && activeLocations.length === 0 && <p className="mt-2 text-xs text-slate-400">No active private locations. Runs will use the cloud runner.</p>}</div>
                    <fieldset disabled={!canSaveProfile}><legend className={launchLabel}>Emulation profiles</legend><div className="grid max-h-40 gap-2 overflow-auto sm:grid-cols-2"><label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={executionProfile.deviceProfileIds.includes("desktop")} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, deviceProfileIds: event.target.checked ? [...current.deviceProfileIds, "desktop"] : current.deviceProfileIds.filter((id) => id !== "desktop") })); }} className="accent-cyan-400" />Desktop default</label>{matrixDeviceProfiles.map((profile) => <label key={profile.id} className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={executionProfile.deviceProfileIds.includes(profile.id)} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, deviceProfileIds: event.target.checked ? [...current.deviceProfileIds, profile.id] : current.deviceProfileIds.filter((id) => id !== profile.id) })); }} className="accent-cyan-400" />{profile.name}</label>)}</div><p className="mt-3 text-xs leading-5 text-slate-400">No selection uses desktop. Create mobile or locale profiles under Devices. Mobile emulation supports Chromium and WebKit.</p></fieldset>
                  </> : <p className="text-xs leading-5 text-slate-400">Configured BrowserStack targets determine browsers and use the hosted runner. Saved emulation profiles remain part of this matrix; clear the cloud selection to edit them.</p>}
                </LaunchSettings>}
                <fieldset disabled={!canSaveProfile} className="min-w-0 space-y-4">
                <LaunchSettings title="Data & run limits" description={(selectedMatrixDataSet ? selectedMatrixDataSet.name + " · " : "No dataset · ") + executionProfile.retryLimit + " retries · " + executionProfile.maxRuns + " run cap"}>
                  <div><label htmlFor="suite-run-dataset" className={launchLabel}>Dataset</label><select id="suite-run-dataset" aria-label="Dataset" value={executionProfile.datasetId || ""} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, datasetId: event.target.value || null })); }} className={launchInput}><option value="">No dataset</option>{matrixDataSets.map((set) => <option key={set.id} value={set.id}>{set.name} ({set.rowCount} rows)</option>)}</select></div>
                  <div className="grid gap-3 sm:grid-cols-2"><div><label htmlFor="suite-run-retries" className={launchLabel}>Retries</label><input id="suite-run-retries" aria-label="Retries" type="number" min="0" max="5" value={executionProfile.retryLimit} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, retryLimit: Number(event.target.value) })); }} className={launchInput} /></div><div><label htmlFor="suite-run-cap" className={launchLabel}>Run cap</label><input id="suite-run-cap" aria-label="Run cap" type="number" min="1" max="250" value={executionProfile.maxRuns} onChange={(event) => { setProfileSaved(false); setExecutionProfile((current) => ({ ...current, maxRuns: Number(event.target.value) })); }} className={launchInput} /></div></div>
                </LaunchSettings>
                {!runner.hosted && <ManagedDataPicker value={suiteManagedData(executionProfile.parameters)} onChange={(selection) => { setProfileSaved(false); setExecutionProfile((current) => { const previous = current.parameters.__testimprint && typeof current.parameters.__testimprint === "object" && !Array.isArray(current.parameters.__testimprint) ? current.parameters.__testimprint as Record<string, unknown> : {}; return { ...current, parameters: { ...current.parameters, __testimprint: { ...previous, managedData: selection } } }; }); }} />}
                </fieldset>
              </fieldset>
              <LaunchSummary items={[
                { label: "Flows", value: flows.length + (flows.length === 1 ? " flow" : " flows") },
                { label: "Environments", value: selectedMatrixEnvironments.length ? selectedMatrixEnvironments.join(", ") : nativeMatrix ? "No environment variables" : "Ad-hoc target" },
                { label: nativeMatrix ? "Application" : "Target URL", value: nativeMatrix ? selectedMatrixApp?.name ?? "Choose an app build" : selectedMatrixEnvironments.length ? "From selected environments" : runUrl || "Enter a target URL" },
                { label: "Execution", value: matrixExecutionSummary },
                { label: "Dataset", value: selectedMatrixDataSet ? selectedMatrixDataSet.name + " · " + selectedMatrixDataSet.rowCount + " rows" : "No dataset" },
                { label: "Data & authentication", value: managedDataSummary(suiteManagedData(executionProfile.parameters)) },
              ]} note={canSaveProfile ? "Running or creating a schedule saves this selection first. The server validates the full matrix, retry policy, provider constraints, and run cap before dispatch." : "Runs use the saved execution profile. Changing the profile requires permission to edit suites and manage quality."} />
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4"><p className="max-w-lg text-xs leading-5 text-slate-400">{!profileLoaded ? "Loading the saved execution profile…" : matrixTarget === "device" ? "Device Lab targets determine their runner. Environments and data rows expand the matrix." : "Browser, emulation, environment and data selections expand the matrix."}</p><button type="button" onClick={runSuite} disabled={!canRun || (runLocationId === "cloud" && !runner.canDefault) || !profileLoaded || running || flows.length === 0} className="w-full rounded-lg bg-cyan-400 px-6 py-3 text-sm font-bold !text-slate-950 transition-colors hover:bg-cyan-300 disabled:opacity-50 sm:w-auto">{running ? "Starting…" : "Run Suite"}</button></div>
            </section>

          {/* Schedules */}
          <section id="suite-schedules" className="tl-schedule">
            <article className="panel p-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-5">
                <h2 className="font-display text-lg font-bold text-white">Schedules</h2><Link className="tl-text" to="/dashboard/schedules">All schedules<Icon name="next"/></Link>
              </div>

              <div className="p-6">
                {canSchedule && <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={scheduleName}
                    onChange={(e) => setScheduleName(e.target.value)}
                    aria-label="Schedule name" placeholder="Schedule name (optional)"
                    className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-500"
                  />
                  <select
                    value={scheduleIntervalMinutes}
                    onChange={(e) => setScheduleIntervalMinutes(e.target.value)}
                    aria-label="Schedule interval"
                    className="rounded-xl border border-white/10 bg-slate-900 px-4 py-3 text-sm text-white outline-none transition-all focus:border-cyan-500 focus:bg-slate-800"
                  >
                    <option value="15" className="bg-slate-900 text-white">Every 15 minutes</option>
                    <option value="30" className="bg-slate-900 text-white">Every 30 minutes</option>
                    <option value="60" className="bg-slate-900 text-white">Every 1 hour</option>
                    <option value="360" className="bg-slate-900 text-white">Every 6 hours</option>
                    <option value="1440" className="bg-slate-900 text-white">Every 24 hours</option>
                  </select>
                </div>

                <div className="tl-delivery">
                  <input
                    type="url"
                    aria-label="Scheduled run target URL"
                    disabled={matrixTarget === "device" && executionProfile.mobileMode === "native"}
                    value={scheduleTargetUrl}
                    onChange={(e) => setScheduleTargetUrl(e.target.value)}
                    placeholder="Scheduled run target URL"
                    className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-500"
                  />
                  <select
                    disabled={matrixTarget === "device"||executionProfile.browserCloudTargetIds.length>0}
                    value={matrixTarget === "device"||executionProfile.browserCloudTargetIds.length ? "cloud" : scheduleLocationId}
                    onChange={(e) => setScheduleLocationId(e.target.value)}
                    className="rounded-xl border border-white/10 bg-slate-900 px-4 py-3 text-sm text-white outline-none transition-all focus:border-cyan-500 focus:bg-slate-800"
                    aria-label="Scheduled execution location"
                  >
                    <option value="cloud" disabled={!runner.canDefault} className="bg-slate-900 text-white">{matrixTarget === "device" ? "Device Lab target runner" : runner.label}</option>
                    {activeLocations.map((location) => (
                      <option key={location.id} value={location.id} className="bg-slate-900 text-white">
                        {location.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={createSchedule}
                    disabled={(scheduleLocationId === "cloud" && !runner.canDefault) || !profileLoaded || savingSchedule || flows.length === 0}
                    className="rounded-xl bg-cyan-500 px-5 py-3 text-sm font-bold text-slate-900 transition-all hover:bg-cyan-400 disabled:opacity-60"
                  >
                    {savingSchedule ? "Saving…" : "Create Schedule"}
                  </button>
                </div>

                <p className="mt-3 text-xs leading-5 text-slate-500">Schedules use this suite’s saved execution matrix.{canSaveProfile && " Creating a schedule saves the displayed targets, environments, and data settings first."}{!runner.hosted && " Device Lab targets determine their own runner for native matrices."}</p>
                {!runner.hosted && <div className="mt-3">
                  <input
                    type="url"
                    value={scheduleWebhookUrl}
                    onChange={(e) => setScheduleWebhookUrl(e.target.value)}
                    aria-label="Webhook URL for alerts" placeholder="Webhook URL for alerts (optional)"
                    className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white outline-none transition-all focus:border-cyan-500 focus:bg-white/10 placeholder:text-slate-500"
                  />
                </div>}

                </>}
                <div className="mt-6 grid gap-3">
                  {schedules.length === 0 ? (
                    <div className="rounded-xl border border-white/5 bg-white/5 px-6 py-6 text-sm text-slate-400 text-center">
                      No schedules yet.
                    </div>
                  ) : (
                    schedules.map((schedule) => (
                      <div key={schedule.id} className="rounded-xl border border-white/5 bg-white/[0.03] px-5 py-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <strong className="block text-sm font-semibold text-white">
                              {schedule.name || "Scheduled Suite Run"}
                            </strong>
                            <span className="mt-2 inline-flex gap-2 text-xs text-slate-400">
                              <span className="rounded-md bg-white/5 px-2 py-1">{formatInterval(schedule.intervalMinutes)}</span>
                              <span className="rounded-md bg-white/5 px-2 py-1">{schedule.environment}</span>
                              <span className="rounded-md bg-white/5 px-2 py-1">{savedMobileMatrix.enabled ? savedMobileMatrix.mode === "native" ? "Native app" : "Mobile web" : schedule.browser}</span>
                            </span>
                          </div>
                          <span className={`rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest ${schedule.active ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-white/5 text-slate-400 border border-white/10"}`}>
                            {schedule.active ? "active" : "paused"}
                          </span>
                        </div>

                        <div className="mt-3 text-xs text-slate-400">
                          <div>Target: <span className="text-cyan-300">{schedule.targetUrl || (savedMobileMatrix.enabled && savedMobileMatrix.mode === "native" ? "Saved app build / device matrix" : "Saved environment matrix")}</span></div>
                          <div>
                            Location:{" "}
                            <span className="text-cyan-300">
                              {savedMobileMatrix.enabled ? "Selected Device Lab targets" : schedule.privateLocationId
                                ? locationNameById.get(schedule.privateLocationId) ||
                                  "Private location"
                                : "Cloud Runner"}
                            </span>
                          </div>
                          <div>Next run: {schedule.active ? formatDateTime(schedule.nextRunAt) : "Paused"}</div>
                          {schedule.lastRunAt && <div>Last run: {formatDateTime(schedule.lastRunAt)}</div>}
                          {schedule.webhookUrl && <div>Webhook configured</div>}
                        </div>

                        <div className="mt-3 flex gap-2">
                          <button
                            type="button"
                            disabled={!canSchedule}
                            onClick={() => toggleSchedule(schedule.id, !schedule.active)}
                            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/10"
                          >
                            {schedule.active ? "Pause" : "Resume"}
                          </button>
                          <button
                            type="button"
                            disabled={!canManageSchedules}
                            onClick={() => removeSchedule(schedule.id)}
                            className="rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-400 transition-colors hover:bg-rose-500/20"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </article>
          </section>

            </div>
            <div className="tl-stack tl-side">
              <SuiteCases key={suite.id} suite={suite} editable={editable} />
          {/* Flows in suite */}
          <section id="suite-flows" className="tl-flow-list">
            <article className="panel p-0 overflow-hidden">
              <div className="border-b border-white/5 px-6 py-5 bg-white/[0.02] flex items-center justify-between">
                <h2 className="font-display text-lg font-bold text-white">{flows.length} flow{flows.length !== 1 && "s"} in this suite</h2>
                {canRecord && (
                  <button type="button" onClick={launchDesktopRecorder} className="tl-btn"
                    disabled={recorder === "opening" || recorder === "refreshing"}>
                    <Icon name="record"/>
                    {recorder === "opening" ? "Connecting…" : runner.hosted ? "Open desktop recorder" : "Record New Flow (Desktop)"}
                  </button>
                )}
              </div>

              <div className="p-6">
                {canRecord && runner.hosted && (
                  <div className="mb-4 space-y-2 text-[13px] leading-5 text-[var(--ink)]">
                    <p role="status">
                      {recorder === "updated" ? "List refreshed. New browser flows appear here after you publish them from Web mode."
                        : recorder === "idle" || recorder === "opening" ? "Use Web mode in TestImprint Recorder 0.1.1 or later. Cloud accepts browser flows only."
                        : "Allow the browser to open TestImprint Recorder within one minute. Record in Web mode, choose Publish, then refresh the flows here."}
                    </p>
                    {recorder !== "idle" && recorder !== "opening" && (
                      <button type="button" className="tl-btn" disabled={recorder === "refreshing"} onClick={refreshRecordedFlows}>
                        <Icon name="refresh"/>{recorder === "refreshing" ? "Refreshing…" : "Refresh flows"}
                      </button>
                    )}
                  </div>
                )}
                {canRecord && recorderError && <p className="tl-error" role="alert">{recorderError}</p>}
                {/* Add flow */}
                {editable && (available.length > 0 ? (
                  <div className="mb-6 flex gap-3">
                    <select aria-label="Flow to add" value={selectedFlowId} onChange={(e) => setSelectedFlowId(e.target.value)} className="flex-1 rounded-xl border border-white/10 bg-slate-900 px-4 py-3 text-sm outline-none focus:border-cyan-500 focus:bg-slate-800 text-white">
                      <option value="" className="bg-slate-900 text-white">Select a flow to add...</option>
                      {available.map((f) => <option key={f.id} value={f.id} className="bg-slate-900 text-white">{f.name} ({f.stepCount} steps)</option>)}
                    </select>
                    <button type="button" onClick={addFlow} disabled={!selectedFlowId} className="rounded-xl border border-white/10 bg-white/10 px-5 py-3 text-sm font-bold text-white transition-all hover:bg-white/20 disabled:opacity-50">Add</button>
                  </div>
                ) : runner.hosted && canRecord ? null : (
                  <div className="mb-6 rounded-xl border border-white/5 bg-white/5 px-4 py-3 text-sm text-slate-400 text-center">
                    No available flows to add. Go to the Dashboard to create a new flow.
                  </div>
                ))}

                <div className="grid gap-3">
                  {flows.length === 0 ? (
                    <div className="rounded-xl border border-white/5 bg-white/5 px-6 py-8 text-center text-sm text-slate-400">
                      No flows in this suite yet.{editable && available.length > 0 && " Add one above."}
                    </div>
                  ) : (
                    flows.map((flow) => (
                      <div key={flow.id} className="flex items-center justify-between rounded-xl border border-white/5 bg-white/[0.03] px-5 py-4 transition-all hover:bg-white/[0.05]">
                        <div>
                          <Link className="font-semibold hover:text-cyan-300" to="/dashboard/flows/$id" params={{ id: flow.id }}>{flow.name}</Link> {flow.projectId !== suite.projectId && <ProjectBadge id={flow.projectId} force />}
                          <span className="mt-2 flex gap-2 text-xs font-medium text-slate-500">
                            <span className="bg-white/5 px-2 py-1 rounded-md">{flow.stepCount} step{flow.stepCount === 1 ? "" : "s"}</span>
                            <span className="bg-white/5 px-2 py-1 rounded-md">{flow.source}</span>
                          </span>
                        </div>
                        {editable && <button type="button" onClick={() => removeFlow(flow.id)} className="text-xs font-bold text-rose-400 hover:text-rose-300 bg-rose-500/10 px-3 py-1.5 rounded-full transition-colors">Remove</button>}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </article>
          </section>

          {/* Recent runs */}
          {runs.length > 0 && (
            <section className="tl-recent">
              <article className="panel p-0 overflow-hidden">
                <div className="border-b border-white/5 px-6 py-5 bg-white/[0.02]">
                  <h2 className="font-display text-lg font-bold text-white">Recent Runs</h2>
                </div>
                <div className="p-6 grid gap-3">
                  {runs.map((run) => (
                    <Link key={run.id} to="/dashboard/runs/$id" params={{ id: run.id }} className="flex items-center justify-between rounded-xl border border-white/5 bg-white/[0.03] px-5 py-4 transition-all hover:bg-white/[0.06] hover:border-white/20 group">
                      <div>
                        <strong className="block text-sm font-medium text-slate-200 group-hover:text-cyan-300 transition-colors">{run.flow?.name || run.flowName || "Unknown Flow"}</strong>
                        <span className="mt-1 block text-xs text-slate-500">{run.duration ? `${(run.duration / 1000).toFixed(1)}s` : "pending"}</span>
                      </div>
                      <span className={`rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-widest ${STATUS_STYLES[run.status] || ""}`}>{run.status}</span>
                    </Link>
                  ))}
                </div>
              </article>
            </section>
          )}
            </div>
          </div>
            {/* Delete */}
            {editable && can(workspace, "suites:delete") && (!schedules.length || canManageSchedules) && <div className="tl-delete">
              {confirmDelete ? (
                <div className="inline-flex items-center gap-3 rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3">
                  <span className="text-sm font-medium text-rose-400">Delete this suite?</span>
                  <button type="button" onClick={deleteSuite} disabled={deleting} className="rounded-full bg-rose-500 px-4 py-1.5 text-xs font-bold text-slate-900 transition-colors hover:bg-rose-400 disabled:opacity-50">{deleting ? "Deleting\u2026" : "Yes, delete"}</button>
                  <button type="button" onClick={() => setConfirmDelete(false)} disabled={deleting} className="text-xs font-bold text-slate-300 hover:text-white transition-colors">Cancel</button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmDelete(true)} className="rounded-xl border border-white/10 bg-transparent px-4 py-2 text-sm font-medium text-rose-400 transition-colors hover:bg-rose-500/10 hover:border-rose-500/30">Delete Suite</button>
              )}
            </div>}
        </div>
    </>
  );
}
