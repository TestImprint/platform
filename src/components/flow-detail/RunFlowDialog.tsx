import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { environmentsQueryOptions, flowQueryOptions, locationsQueryOptions } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  emptyMobileTarget,
  labAppsQuery,
  labDevicesQuery,
  mobileTargetError,
  type MobileRunInput,
} from "@/lib/device-lab-api";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";
import type { PrivateLocationSummary } from "@/lib/types";
import type { FlowDetail } from "../FlowDetailClient";
import { BrowserCloudTargetPicker, browserCloudQuery } from "../browser-cloud/BrowserCloudSettings";
import MobileTargetPicker, { MobileExecutionOptions } from "../device-lab/MobileTargetPicker";
import { LaunchModal } from "../run-launch/LaunchModal";
import { useHostedRunner } from "../HostedUsage";
import {
  LaunchSettings,
  LaunchSummary,
  launchInput,
  launchLabel,
  managedDataSummary,
} from "../run-launch/LaunchSetup";
import { ManagedDataPicker, type ManagedDataSelection } from "../test-data/ManagedDataPicker";

type RunFlow = Pick<FlowDetail, "id" | "name" | "source" | "steps" | "externalTestKey">;

export function runFlowConfig({ id, name, source, steps, externalTestKey }: RunFlow) {
  const url = steps.find(
    (step) => step.action === "navigate" && typeof step.value === "string" && step.value,
  )?.value;
  return {
    id,
    name,
    externalTestKey,
    nativeRequired: source === "mobile" || steps.some((step) => step.action === "mobile"),
    recordedUrl: typeof url === "string" ? url : "",
  };
}

type RunFlowDialogProps = {
  flow: ReturnType<typeof runFlowConfig>;
  locations: PrivateLocationSummary[];
  open: boolean;
  onClose: () => void;
};

// The detail page already has parsed steps. Keep the shared query cache in its
// wire format when loading a single saved definition directly from the library.
function selectRunFlow(data: unknown) {
  const raw = data as Omit<RunFlow, "steps"> & { steps: string };
  const steps = JSON.parse(raw.steps);
  if (!Array.isArray(steps)) throw new Error("Could not read the saved flow steps.");
  return runFlowConfig({ ...raw, steps });
}

export function LibraryRunDialog({ flowId, onClose }: { flowId: string; onClose: () => void }) {
  const { user, isLoading } = useAuth();
  const enabled = can(user?.activeWorkspace, "runs:execute");
  const flow = useQuery({ ...flowQueryOptions(flowId), select: selectRunFlow, enabled });
  const locations = useQuery({ ...locationsQueryOptions(), enabled });
  const error =
    !isLoading && !enabled
      ? "You don’t have permission to run flows in this workspace."
      : flow.data?.externalTestKey
        ? "This test runs in its external framework. Upload results in Settings → Reporters."
        : flow.error?.message || locations.error?.message;

  if (error || !flow.data || !locations.data) {
    return (
      <LaunchModal labelledBy="flow-run-title" onClose={onClose}>
        <h3 id="flow-run-title" className="font-display text-xl font-bold text-white">
          Run flow
        </h3>
        <p role={error ? "alert" : "status"} className="my-4 text-sm text-slate-300">
          {error || "Loading run settings…"}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-white/15 px-4 py-2 text-sm text-slate-200"
        >
          {error ? "Close" : "Cancel"}
        </button>
      </LaunchModal>
    );
  }
  return <RunFlowDialog key={flowId} flow={flow.data} locations={locations.data} open onClose={onClose} />;
}

// Stay mounted on the detail page so closing and reopening keeps the user's choices.
export function RunFlowDialog({ flow, locations, open, onClose }: RunFlowDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const workspaceId = user?.activeWorkspace?.id;
  const canRun = can(user?.activeWorkspace, "runs:execute") && !flow.externalTestKey;
  const { nativeRequired, recordedUrl } = flow;
  const { data: environments = [], isPending: loadingEnvironments } = useQuery(environmentsQueryOptions());
  const [selectedEnvironmentId, setEnvironmentId] = useState<string>();
  const defaultEnvironment = environments.find((item) => item.isDefault) ?? environments[0];
  const environmentId = selectedEnvironmentId ?? defaultEnvironment?.id ?? "__adhoc__";
  const [customUrl, setTargetUrl] = useState<string>();
  const targetUrl = customUrl ?? (defaultEnvironment ? "" : recordedUrl);
  const [environment, setEnvironment] = useState("staging");
  const [browser, setBrowser] = useState("chromium");
  const [deviceProfileId, setDeviceProfileId] = useState("");
  const [managedData, setManagedData] = useState<ManagedDataSelection>({ factoryIds: [], accountPoolIds: [] });
  const [configuredTarget, setMobileTarget] = useState(emptyMobileTarget);
  const mobileTarget =
    nativeRequired && configuredTarget.target === "browser"
      ? { ...configuredTarget, target: "device" as const, mobileMode: "native" as const }
      : configuredTarget;
  const labDevices = useQuery({ ...labDevicesQuery(), enabled: open });
  const labApps = useQuery({ ...labAppsQuery(), enabled: open && mobileTarget.target === "device" });
  const nativeRun = mobileTarget.target === "device" && mobileTarget.mobileMode === "native";
  const deviceProfiles = useQuery({
    queryKey: ["device-profiles"],
    queryFn: () => fetchJson<{ profiles: Array<{ id: string; name: string }> }>("/api/device-profiles"),
  });
  const [locationId, setLocationId] = useState("");
  const runner = useHostedRunner();
  const needsLocation = !locationId && !runner.canDefault;
  const [browserCloudTargetId, setBrowserCloudTargetId] = useState("");
  const browserCloud = useQuery({ ...browserCloudQuery(), enabled: open && mobileTarget.target === "browser" });
  const [runError, setRunError] = useState("");

  const useAdHoc = environmentId === "__adhoc__";
  const selectedRunEnvironment = environments.find((item) => item.id === environmentId);
  const selectedRunDevice = labDevices.data?.devices.find((item) => item.id === mobileTarget.mobileDeviceId);
  const selectedRunApp = labApps.data?.apps.find((item) => item.id === mobileTarget.appBuildId);
  const selectedCloudTarget = browserCloud.data?.targets.find((item) => item.id === browserCloudTargetId);
  const selectedProfileName = deviceProfileId
    ? (deviceProfiles.data?.profiles.find((item) => item.id === deviceProfileId)?.name ??
      "Selected device profile")
    : "Desktop (default)";
  const runExecutionSummary =
    mobileTarget.target === "device"
      ? selectedRunDevice
        ? `${selectedRunDevice.name} · ${mobileTarget.mobileMode === "native" ? "native app" : "mobile web"} · ${selectedRunDevice.driver}`
        : "Choose a Device Lab target"
      : browserCloudTargetId
        ? `BrowserStack · ${selectedCloudTarget?.name ?? "selected target"} · ${selectedProfileName}`
        : `${browser} · ${locationId ? (locations.find((item) => item.id === locationId)?.name ?? "Selected private runner") : runner.label} · ${selectedProfileName}`;

  const runMutation = useMutation({
    mutationFn: async (
      data: MobileRunInput & {
        environmentId?: string;
        targetUrl?: string;
        environment: string;
        browser: string;
        locationId?: string;
        deviceProfileId?: string;
        browserCloudTargetId?: string;
        parameters?: Record<string, unknown>;
      },
    ) =>
      fetchJson<{ id: string }>(`/api/flows/${flow.id}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(workspaceId ? { "X-Workspace": workspaceId } : {}) },
        body: JSON.stringify(data),
      }),
    onSuccess: ({ id }) => {
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      void queryClient.invalidateQueries({ queryKey: ["flows", "library", workspaceId] });
      onClose();
      void navigate({ to: "/dashboard/runs/$id", params: { id } });
    },
    onError: (err) => setRunError(err.message || "Failed to start run"),
  });

  function startRun(e: React.FormEvent) {
    e.preventDefault();
    if (!canRun || needsLocation || loadingEnvironments || runMutation.isPending) return;
    setRunError("");
    if (!nativeRun && !useAdHoc && !environmentId) {
      setRunError("Pick an environment or choose an ad-hoc URL");
      return;
    }
    if (!nativeRun && useAdHoc && !targetUrl) {
      setRunError("Target URL is required");
      return;
    }
    const mobileError = mobileTargetError(
      mobileTarget,
      labDevices.data?.devices ?? [],
      labApps.data?.apps ?? [],
    );
    if (mobileError) {
      setRunError(mobileError);
      return;
    }
    if (nativeRequired && mobileTarget.target !== "device") {
      setRunError("Native mobile steps require a Device Lab target.");
      return;
    }
    runMutation.mutate({
      environmentId: useAdHoc || !environmentId || environmentId === "__none__" ? undefined : environmentId,
      targetUrl: useAdHoc && !nativeRun ? targetUrl.trim() : undefined,
      environment,
      browser,
      ...(managedData.factoryIds.length || managedData.accountPoolIds.length || managedData.sessionProfileId
        ? { parameters: { __testimprint: { managedData } } }
        : {}),
      ...(mobileTarget.target === "device"
        ? {
            mobileDeviceId: mobileTarget.mobileDeviceId,
            mobileMode: mobileTarget.mobileMode,
            appBuildId: nativeRun ? mobileTarget.appBuildId : undefined,
            mobileOptions: mobileTarget.mobileOptions,
          }
        : {
            deviceProfileId: deviceProfileId || undefined,
            locationId: browserCloudTargetId ? undefined : locationId || undefined,
            browserCloudTargetId: browserCloudTargetId || undefined,
          }),
    });
  }

  if (!open || !canRun) return null;
  const missingTarget = !nativeRun && (!environmentId || (useAdHoc && !targetUrl.trim()));
  const missingDevice =
    mobileTarget.target === "device" &&
    (!mobileTarget.mobileDeviceId || (nativeRun && !mobileTarget.appBuildId));

  return (
    <LaunchModal labelledBy="flow-run-title" onClose={onClose}>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 id="flow-run-title" className="font-display text-xl font-bold text-white">
            Run flow
          </h3>
          <p className="mt-2 break-words text-sm leading-6 text-slate-400">{flow.name}</p>
        </div>
        <button
          type="button"
          aria-label="Close run setup"
          onClick={onClose}
          className="rounded-lg px-2 py-1 text-xl leading-none text-slate-400 hover:bg-white/10 hover:text-white"
        >
          ×
        </button>
      </div>
      <form onSubmit={startRun} className="space-y-4">
        <fieldset disabled={loadingEnvironments || runMutation.isPending} className="min-w-0 space-y-4">
          <section
            aria-labelledby="flow-run-target-title"
            className="min-w-0 space-y-4 rounded-xl border border-white/10 bg-[var(--workspace-panel,#171c24)] p-4"
          >
            <div>
              <h4 id="flow-run-target-title" className="text-sm font-semibold text-white">
                Environment & target
              </h4>
              <p className="mt-1 text-xs leading-5 text-slate-400">
                Select the application and the kind of device that will execute this flow.
              </p>
            </div>
            {!nativeRun ? (
              <>
                <div>
                  <label htmlFor="run-environment-id" className={launchLabel}>
                    Environment
                  </label>
                  <select
                    id="run-environment-id"
                    autoFocus
                    value={environmentId}
                    onChange={(event) => setEnvironmentId(event.target.value)}
                    className={launchInput}
                  >
                    {environments.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label} - {item.baseUrl}
                        {item.isDefault ? " (default)" : ""}
                      </option>
                    ))}
                    <option value="__adhoc__">Ad-hoc URL…</option>
                  </select>
                </div>
                {useAdHoc && (
                  <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
                    <div>
                      <label htmlFor="run-target-url" className={launchLabel}>
                        Target URL
                      </label>
                      <input
                        id="run-target-url"
                        type="url"
                        value={targetUrl}
                        onChange={(event) => setTargetUrl(event.target.value)}
                        placeholder="https://staging.example.com"
                        required
                        className={launchInput}
                      />
                    </div>
                    <div>
                      <label htmlFor="run-environment-label" className={launchLabel}>
                        Environment label
                      </label>
                      <input
                        id="run-environment-label"
                        type="text"
                        value={environment}
                        onChange={(event) => setEnvironment(event.target.value)}
                        placeholder="staging"
                        aria-label="Environment label"
                        className={launchInput}
                      />
                    </div>
                  </div>
                )}
                {selectedRunEnvironment && (
                  <p className="break-all text-xs leading-5 text-slate-400">
                    Target: <span className="text-slate-200">{selectedRunEnvironment.baseUrl}</span>
                  </p>
                )}
              </>
            ) : (
              <div>
                <label htmlFor="run-native-environment" className={launchLabel}>
                  Variables environment (optional)
                </label>
                <select
                  id="run-native-environment"
                  autoFocus
                  aria-label="Variables environment (optional)"
                  value={useAdHoc ? "__none__" : environmentId}
                  onChange={(event) => setEnvironmentId(event.target.value)}
                  className={launchInput}
                >
                  <option value="__none__">No environment variables</option>
                  {environments.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs leading-5 text-slate-400">
                  Use environment variables for native inputs and API steps. Native runs do not require a target
                  URL.
                </p>
              </div>
            )}
            {!runner.hosted && <MobileTargetPicker
              value={mobileTarget}
              onChange={(next) => {
                if (!(next.target === "device" && next.mobileMode === "native") && environmentId === "__none__")
                  setEnvironmentId("__adhoc__");
                setMobileTarget(next);
              }}
              nativeRequired={nativeRequired}
              showSessionOptions={false}
            />}
            {runner.hosted && <p className="text-sm text-slate-300">
              {nativeRequired ? "Mobile tests are unavailable during the beta."
                : needsLocation ? "Select an online private runner under Browser & runner to continue."
                : "Use a private runner for internal sites and API steps. Hosted Chromium supports public sites only."}
            </p>}
          </section>
          {mobileTarget.target === "browser" && (
            <LaunchSettings
              title="Browser & runner"
              description={
                browserCloudTargetId
                  ? "BrowserStack target selected · expand to change provider or emulation."
                  : browser +
                    " · " +
                    (locationId
                      ? (locations.find((item) => item.id === locationId)?.name ?? "Private runner")
                      : runner.label) +
                    " · " +
                    selectedProfileName
              }
            >
              {!runner.hosted && <BrowserCloudTargetPicker
                value={browserCloudTargetId}
                onChange={(value) => {
                  setBrowserCloudTargetId(value);
                  if (value) setLocationId("");
                }}
              />}
              {!browserCloudTargetId ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="run-browser" className={launchLabel}>
                      Browser
                    </label>
                    <select
                      id="run-browser"
                      value={browser}
                      onChange={(event) => setBrowser(event.target.value)}
                      className={launchInput}
                    >
                      <option value="chromium">chromium</option>
                      {!runner.hosted && <option value="firefox">firefox</option>}
                      {!runner.hosted && <option value="webkit">webkit</option>}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="run-location" className={launchLabel}>
                      Runner
                    </label>
                    <select
                      id="run-location"
                      value={locationId}
                      onChange={(event) => setLocationId(event.target.value)}
                      className={launchInput}
                    >
                      <option value="" disabled={!runner.canDefault}>{runner.label}</option>
                      {locations
                        .filter((item) => item.active && item.id !== runner.data?.managedLocationId)
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} {item.status === "online" ? "(online)" : "(offline)"}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              ) : (
                <p className="text-xs leading-5 text-slate-400">
                  The configured BrowserStack target determines the browser and hosted runner. Its availability
                  is checked when the session starts.
                </p>
              )}
              <div>
                <label htmlFor="run-device-profile" className={launchLabel}>
                  Device profile
                </label>
                <select
                  id="run-device-profile"
                  aria-label="Device profile"
                  value={deviceProfileId}
                  onChange={(event) => setDeviceProfileId(event.target.value)}
                  className={launchInput}
                >
                  <option value="">Desktop (default)</option>
                  {deviceProfiles.data?.profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs leading-5 text-slate-400">
                  Profiles emulate browser settings. Connected hardware is selected under Execution target.
                </p>
              </div>
            </LaunchSettings>
          )}
          {mobileTarget.target === "device" && selectedRunDevice?.driver === "appium" && (
            <MobileExecutionOptions
              value={mobileTarget.mobileOptions}
              onChange={(mobileOptions) => setMobileTarget((current) => ({ ...current, mobileOptions }))}
            />
          )}
          {!runner.hosted && <ManagedDataPicker value={managedData} onChange={setManagedData} />}
        </fieldset>
        <LaunchSummary
          items={[
            {
              label: "Environment",
              value:
                selectedRunEnvironment?.label ??
                (nativeRun
                  ? "No environment variables"
                  : useAdHoc
                    ? "Ad-hoc · " + environment
                    : "Choose an environment"),
            },
            {
              label: nativeRun ? "Application" : "Target URL",
              value: nativeRun
                ? (selectedRunApp?.name ?? "Choose an app build")
                : selectedRunEnvironment?.baseUrl || targetUrl || "Enter a target URL",
            },
            { label: "Execution", value: runExecutionSummary },
            { label: "Data & authentication", value: managedDataSummary(managedData) },
          ]}
          note="The definition and environment inputs are frozen when the run is dispatched. Server validation and required quality checks still apply."
        />
        {runError && (
          <p
            role="alert"
            className="rounded-lg border border-rose-400/25 bg-rose-400/10 p-3 text-sm leading-5 text-rose-300"
          >
            {runError}
          </p>
        )}
        <div className="sticky -bottom-4 -mx-4 flex gap-3 border-t border-white/10 bg-[var(--workspace-panel,#171c24)] px-4 pb-4 pt-4 sm:-bottom-6 sm:-mx-6 sm:px-6 sm:pb-6">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-lg border border-white/15 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loadingEnvironments || runMutation.isPending || missingTarget || missingDevice || needsLocation}
            className="flex-1 rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-bold !text-slate-950 hover:bg-cyan-300 hover:!text-slate-950 disabled:opacity-50"
          >
            {runMutation.isPending ? "Starting…" : "Start run"}
          </button>
        </div>
      </form>
    </LaunchModal>
  );
}
