import { can } from "@/lib/permissions";
import { Link } from "@tanstack/react-router";
import Icon from "./navbar/Icon";
import "./execution.css";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson } from "@/lib/fetch-json";
import { useAuth } from "@/lib/auth";
import type { DeviceConfig } from "@/server/device-profiles";

type Profile = { id: string; name: string; config: DeviceConfig };
type State = { profiles: Profile[]; presets: Array<{ name: string; config: DeviceConfig }> };
const defaultConfig: DeviceConfig = {
  viewport: { width: 1280, height: 720 },
  isMobile: false,
  hasTouch: false,
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "no-preference",
};
const inputStyle = "block w-full";
function Viewport({ config }: { config: DeviceConfig }) {
  const width = Math.max(1, config.viewport.width);
  const height = Math.max(1, config.viewport.height);
  const scale = Math.min(112 / width, 72 / height);
  const w = width * scale,
    h = height * scale;
  return (
    <svg
      role="img"
      aria-label={`Viewport ${width} by ${height}`}
      viewBox="0 0 140 90"
      width="126"
      height="82"
      className="text-[var(--ex-accent)]"
    >
      <rect
        x={70 - w / 2}
        y={45 - h / 2}
        width={w}
        height={h}
        rx={Math.min(5, w / 4, h / 4)}
        fill="var(--ex-soft)"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      {w > 14 && h > 14 && (
        <path
          stroke="currentColor"
          opacity=".6"
          d={config.isMobile ? `M${70 - w / 8} ${41 + h / 2}h${w / 4}` : `M${70 - w / 2} ${53 - h / 2}h${w}`}
        />
      )}
    </svg>
  );
}
export default function DeviceProfilesClient() {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "quality:manage");
  const client = useQueryClient();
  const state = useQuery({
    queryKey: ["device-profiles"],
    queryFn: () => fetchJson<State>("/api/device-profiles"),
  });
  const [editing, setEditing] = useState<string | null>(null);
  const editor = useRef<HTMLInputElement>(null);
  const [presetName, setPresetName] = useState("");
  const [name, setName] = useState("");
  const [config, setConfig] = useState<DeviceConfig>(defaultConfig);
  const save = useMutation({
    mutationFn: () =>
      fetchJson<Profile>(`/api/device-profiles${editing ? `/${editing}` : ""}`, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, config }),
      }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["device-profiles"] });
      setPresetName("");
      setName("");
      setEditing(null);
      setConfig(defaultConfig);
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const response = await fetch(`/api/device-profiles/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Could not remove this profile.");
    },
    onSuccess: (_, id) => {
      if (editing === id) reset();
      return client.invalidateQueries({ queryKey: ["device-profiles"] });
    },
  });
  function change<K extends keyof DeviceConfig>(key: K, value: DeviceConfig[K]) {
    setConfig((current) => ({ ...current, [key]: value }));
  }
  function reset() {
    setEditing(null);
    setPresetName("");
    setName("");
    setConfig(defaultConfig);
    save.reset();
  }
  return (
    <div className="ex-workspace">
      <header className="ex-head ex-profile-head">
        <h1 className="font-display">Device profiles</h1>
        <Link className="ex-link" to="/dashboard/device-lab">
          <Icon name="mobile" /> Device Lab
        </Link>
        <button
          type="button"
          aria-label="Refresh profiles"
          title="Refresh profiles"
          className="ex-button ex-square"
          disabled={state.isFetching}
          onClick={() => void state.refetch()}
        >
          <Icon name="refresh" />
        </button>
        {editable && (
          <button
            type="button"
            className="ex-button ex-primary ex-jump"
            onClick={() => {
              if (editing) reset();
              editor.current?.focus();
            }}
          >
            <Icon name="plus" />
            New profile
          </button>
        )}
      </header>
      {(state.error || remove.error) && (
        <p role="alert" className="ex-error">
          {(state.error || remove.error)?.message}
        </p>
      )}
      <div className="ex-grid">
        <section className="ex-box ex-catalog">
          <div className="ex-tools">
            <h2>Saved profiles</h2>
            <span className="ex-count">{state.data?.profiles.length ?? 0}</span>
          </div>
          <article className="ex-row">
            <span className="ex-icon">
              <Icon name="browser" />
            </span>
            <div>
              <h3>Desktop (default)</h3>
              <p>1280 × 720 · en-US · UTC</p>
              <p>Used when no profile is selected.</p>
            </div>
          </article>
          {state.isLoading && <p role="status">Loading device profiles…</p>}
          {state.data?.profiles.map((profile) => (
            <article key={profile.id} className={editing === profile.id ? "ex-row ex-active" : "ex-row"}>
              <span className="ex-icon">
                <Icon name={profile.config.isMobile ? "mobile" : "browser"} />
              </span>
              <div>
                <h3>{profile.name}</h3>
                <p>
                  {profile.config.viewport.width} × {profile.config.viewport.height} ·{" "}
                  {profile.config.isMobile ? "Mobile" : "Desktop"} ·{" "}
                  {profile.config.hasTouch ? "Touch" : "Pointer"}
                </p>
                <p>
                  {profile.config.locale} · {profile.config.timezoneId} ·{" "}
                  {profile.config.colorScheme ?? "light"}
                </p>
              </div>
              {editable && (
                <div className="ex-actions">
                  <button
                    type="button"
                    className="ex-button ex-small"
                    disabled={save.isPending || remove.isPending}
                    onClick={() => {
                      setEditing(profile.id);
                      setName(profile.name);
                      setConfig({ ...defaultConfig, ...profile.config });
                      setPresetName("");
                      save.reset();
                      editor.current?.focus();
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="ex-button ex-small ex-danger"
                    disabled={save.isPending || remove.isPending}
                    onClick={() => {
                      if (window.confirm(`Remove “${profile.name}” from saved profiles?`))
                        remove.mutate(profile.id);
                    }}
                  >
                    Remove
                  </button>
                </div>
              )}
            </article>
          ))}
          {!editable && (
            <p className="ex-note">Managing device profiles requires permission to manage quality.</p>
          )}
        </section>
        {editable && (
          <section className="ex-box">
            <div className="ex-row">
              <div>
                <h2>{editing ? "Edit profile" : "Create a profile"}</h2>
                <p>
                  {config.viewport.width} × {config.viewport.height} px · {config.deviceScaleFactor}× scale
                </p>
                <p>Changes apply to future runs.</p>
              </div>
              <Viewport config={config} />
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate();
              }}
              className="mt-4"
            >
              <fieldset disabled={!editable || save.isPending} className="min-w-0 space-y-3">
                <label className="block space-y-2 text-xs text-slate-400">
                  <span>Start from a preset</span>
                  <select
                    aria-label="Start from a preset"
                    value={presetName}
                    onChange={(event) => {
                      setPresetName(event.target.value);
                      const preset = state.data?.presets.find((item) => item.name === event.target.value);
                      if (preset) {
                        setConfig({ ...defaultConfig, ...preset.config });
                        if (!editing) setName(preset.name);
                      } else {
                        setConfig(defaultConfig);
                        if (!editing) setName("");
                      }
                    }}
                    className={inputStyle}
                  >
                    <option value="">Custom profile</option>
                    {state.data?.presets.map((preset) => (
                      <option key={preset.name}>{preset.name}</option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-2 text-xs text-slate-400">
                  <span>Profile name</span>
                  <input
                    ref={editor}
                    required
                    maxLength={100}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className={inputStyle}
                    placeholder="Mobile checkout / New York"
                  />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  {(["width", "height"] as const).map((dimension) => (
                    <label key={dimension} className="space-y-2 text-xs capitalize text-slate-400">
                      <span>Viewport {dimension}</span>
                      <input
                        required
                        type="number"
                        min={240}
                        max={dimension === "width" ? 3840 : 2160}
                        value={config.viewport[dimension] || ""}
                        onChange={(event) =>
                          change("viewport", { ...config.viewport, [dimension]: Number(event.target.value) })
                        }
                        className={inputStyle}
                      />
                    </label>
                  ))}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-2 text-xs text-slate-400">
                    <span>Locale</span>
                    <input
                      required
                      value={config.locale}
                      onChange={(event) => change("locale", event.target.value)}
                      className={inputStyle}
                    />
                  </label>
                  <label className="space-y-2 text-xs text-slate-400">
                    <span>Timezone</span>
                    <input
                      required
                      value={config.timezoneId}
                      onChange={(event) => change("timezoneId", event.target.value)}
                      className={inputStyle}
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-5 text-xs text-slate-300">
                  <label className="flex gap-2">
                    <input
                      type="checkbox"
                      checked={config.isMobile}
                      onChange={(event) => change("isMobile", event.target.checked)}
                    />
                    Mobile emulation
                  </label>
                  <label className="flex gap-2">
                    <input
                      type="checkbox"
                      checked={config.hasTouch}
                      onChange={(event) => change("hasTouch", event.target.checked)}
                    />
                    Touch input
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-2 text-xs text-slate-400">
                    <span>Pixel scale</span>
                    <input
                      type="number"
                      min={1}
                      max={3}
                      step={0.25}
                      value={config.deviceScaleFactor}
                      onChange={(event) => change("deviceScaleFactor", Number(event.target.value))}
                      className={inputStyle}
                    />
                  </label>
                  <label className="space-y-2 text-xs text-slate-400">
                    <span>Color scheme</span>
                    <select
                      aria-label="Color scheme"
                      value={config.colorScheme}
                      onChange={(event) =>
                        change("colorScheme", event.target.value as DeviceConfig["colorScheme"])
                      }
                      className={inputStyle}
                    >
                      <option value="light">Light</option>
                      <option value="dark">Dark</option>
                      <option value="no-preference">No preference</option>
                    </select>
                  </label>
                </div>
                <label className="block space-y-2 text-xs text-slate-400">
                  <span>User agent (optional)</span>
                  <input
                    value={config.userAgent ?? ""}
                    maxLength={600}
                    onChange={(event) => change("userAgent", event.target.value || undefined)}
                    className={inputStyle}
                  />
                </label>
                <label className="flex gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={config.reducedMotion === "reduce"}
                    onChange={(event) =>
                      change("reducedMotion", event.target.checked ? "reduce" : "no-preference")
                    }
                  />
                  Prefer reduced motion
                </label>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="submit"
                    disabled={!name.trim() || save.isPending}
                    className="ex-button ex-primary"
                  >
                    {save.isPending ? "Saving…" : editing ? "Save profile" : "Create profile"}
                  </button>
                  {editing && (
                    <button type="button" onClick={reset} className="ex-button">
                      Cancel edit
                    </button>
                  )}
                </div>
              </fieldset>
              {save.error && (
                <p role="alert" className="mt-3 text-xs text-rose-300">
                  {save.error.message}
                </p>
              )}
            </form>
          </section>
        )}
      </div>
    </div>
  );
}
