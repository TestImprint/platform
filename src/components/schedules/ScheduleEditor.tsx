import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ScheduleSummary } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fetchJson } from "@/lib/fetch-json";
import type { PrivateLocationSummary } from "@/lib/types";
import { useScheduleSuites, suiteTargets } from "./targets";
import { useHostedRunner } from "../HostedUsage";
import Icon from "../navbar/Icon";
import "./editor.css";

type Props = {
  schedule?: ScheduleSummary;
  onClose: () => void;
  onSaved: (message: string) => void;
};

const intervals = {
  5: "5 minutes",
  15: "15 minutes",
  30: "30 minutes",
  60: "1 hour",
  360: "6 hours",
  720: "12 hours",
  1440: "1 day",
  10080: "7 days",
};

function localMinute(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export default function ScheduleEditor({ schedule, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const workspaceId = useAuth().user?.activeWorkspace?.id ?? "";
  const headers = { "X-Workspace": workspaceId };
  const suites = useScheduleSuites(workspaceId, !schedule);
  const locations = useQuery({
    queryKey: ["locations", "scheduler", workspaceId],
    queryFn: ({ signal }) => fetchJson<PrivateLocationSummary[]>("/api/locations", { headers, signal }),
    enabled: !schedule && !!workspaceId,
  });
  const runner = useHostedRunner();
  const initialMinutes = schedule?.intervalMinutes ?? 60;
  const initialTime = schedule ? localMinute(new Date(schedule.nextRunAt)) : "";
  const [name, setName] = useState(schedule?.name ?? "");
  const [suiteId, setSuiteId] = useState(schedule?.suiteId ?? "");
  const [preset, setPreset] = useState(initialMinutes in intervals ? String(initialMinutes) : "custom");
  const [custom, setCustom] = useState(String(initialMinutes));
  const [time, setTime] = useState(initialTime);
  const [selectedRunner, setSelectedRunner] = useState("");
  const suite = suites.data?.find((item) => item.id === suiteId);
  const matrix = suiteTargets(suite?.executionConfig);
  const locationId = matrix.runner ? "" : selectedRunner;
  const privateRunners = locations.data?.filter(
    (item) => item.active && item.id !== runner.data?.managedLocationId,
  );
  const runnerReady = locationId ? privateRunners?.some((item) => item.id === locationId) : runner.canDefault;
  const incompatible = runner.hosted && !matrix.hosted;
  const intervalMinutes = Number(preset === "custom" ? custom : preset);
  const timeLabel = schedule ? "Next run" : "First run";
  const nameChanged = name.trim() !== (schedule?.name ?? "");
  const canSave = schedule
    ? nameChanged || intervalMinutes !== initialMinutes || time !== initialTime
    : suite && suite._count?.suiteFlows !== 0 && runnerReady && !incompatible;

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>(".sc-field")?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const save = useMutation({
    mutationFn: async (fields: FormData) => {
      // Leave an unchanged timestamp untouched, including its seconds and original UTC offset.
      const next = time && time !== initialTime ? new Date(time) : null;
      if (
        next &&
        (!Number.isFinite(next.getTime()) || localMinute(next) !== time || next.getTime() <= Date.now())
      ) {
        throw new Error("Choose a valid future date and time.");
      }
      const path = `/api/suites/${encodeURIComponent(suiteId)}/schedules`;
      const changes = {
        name: !schedule || nameChanged ? name.trim() || null : undefined,
        intervalMinutes: !schedule || intervalMinutes !== initialMinutes ? intervalMinutes : undefined,
        nextRunAt: next?.toISOString(),
      };
      const body = schedule
        ? changes
        : {
            ...changes,
            active: !fields.has("paused"),
            targetUrl: fields.get("targetUrl")?.toString().trim() || undefined,
            locationId: locationId || undefined,
            webhookUrl: fields.get("webhookUrl")?.toString().trim() || undefined,
          };
      await fetchJson(schedule ? `${path}/${encodeURIComponent(schedule.id)}` : path, {
        method: schedule ? "PATCH" : "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => onSaved(schedule ? "Schedule updated." : "Schedule created."),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSave && !save.isPending) save.mutate(new FormData(event.currentTarget));
  }

  return (
    <dialog
      ref={dialog}
      className="sc-editor"
      aria-labelledby="sc-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!save.isPending) onClose();
      }}
    >
      <form onSubmit={submit} onChange={() => save.isError && save.reset()}>
        <header>
          <h2 className="font-display" id="sc-editor-title">
            {schedule ? "Edit schedule" : "New schedule"}
          </h2>
          <button type="button" aria-label="Close" onClick={onClose} disabled={save.isPending}>
            <Icon name="close" />
          </button>
        </header>
        <fieldset disabled={save.isPending}>
          {schedule ? (
            <p className="sc-editor-suite">
              <Icon name="suite" />
              {schedule.suite.name}
            </p>
          ) : (
            <>
              <label>
                Suite
                <select
                  className="sc-field"
                  aria-label="Suite"
                  required
                  value={suiteId}
                  onChange={(event) => setSuiteId(event.target.value)}
                >
                  <option value="">{suites.isLoading ? "Loading suites…" : "Choose a suite"}</option>
                  {suites.data?.map((item) => (
                    <option key={item.id} value={item.id} disabled={item._count?.suiteFlows === 0}>
                      {item.name}
                      {item._count?.suiteFlows === 0 ? " (no flows)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {suites.error ? (
                <p role="alert">
                  Couldn’t load suites.{" "}
                  <button type="button" onClick={() => void suites.refetch()}>
                    Retry
                  </button>
                </p>
              ) : (
                suites.data?.every((item) => item._count?.suiteFlows === 0) && (
                  <p>
                    Add a test to a <Link to="/dashboard/suites">suite</Link> before scheduling a run.
                  </p>
                )
              )}
            </>
          )}
          <label>
            <span>
              Schedule name <small>Optional</small>
            </span>
            <input
              aria-label="Schedule name"
              className="sc-field"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              placeholder={schedule?.suite.name ?? suite?.name ?? "Nightly regression"}
            />
          </label>
          <div className="sc-editor-pair">
            <label>
              Repeat every
              <select
                className="sc-field"
                aria-label="Repeat every"
                value={preset}
                onChange={(event) => setPreset(event.target.value)}
              >
                {Object.entries(intervals).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                <option value="custom">Custom</option>
              </select>
            </label>
            {preset === "custom" && (
              <label>
                <span>
                  Interval in minutes <small>5–10,080</small>
                </span>
                <input
                  className="sc-field"
                  aria-label="Interval in minutes"
                  required
                  type="number"
                  min={5}
                  max={10080}
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                />
              </label>
            )}
            <label className={preset === "custom" ? "sc-editor-wide" : undefined}>
              <span>
                {timeLabel}
                {!schedule && <small>Optional</small>}
              </span>
              <input
                className="sc-field"
                aria-label={timeLabel}
                type="datetime-local"
                required={!!schedule}
                defaultValue={initialTime}
                onChange={(event) => setTime(event.target.value)}
                aria-describedby="sc-editor-zone"
              />
            </label>
          </div>
          <p id="sc-editor-zone">
            {Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ")} ·{" "}
            {schedule
              ? schedule.active
                ? "Changing the interval keeps the next run time."
                : "This schedule will stay paused."
              : "If blank, the first run is scheduled one interval from now."}
          </p>
          {!schedule && (
            <>
              <div className="sc-editor-pair">
                {matrix.target ? (
                  <label key="saved-target">
                    Target
                    <input className="sc-field" readOnly value={matrix.target} />
                  </label>
                ) : (
                  <label>
                    Target URL
                    <input
                      className="sc-field"
                      name="targetUrl"
                      type="url"
                      required
                      pattern="https?://.+"
                      placeholder="https://staging.example.com"
                    />
                  </label>
                )}
                <label>
                  Runner
                  <select
                    className="sc-field"
                    aria-label="Runner"
                    value={locationId}
                    disabled={!!matrix.runner}
                    onChange={(event) => setSelectedRunner(event.target.value)}
                  >
                    <option value="" disabled={!runner.canDefault}>
                      {matrix.runner ?? runner.label}
                    </option>
                    {!matrix.runner &&
                      privateRunners?.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              {incompatible ? (
                <p role="alert">Hosted suites require Chromium without mobile or BrowserStack targets.</p>
              ) : locations.error && !matrix.runner ? (
                <p role="alert">
                  Couldn’t load private runners.{" "}
                  <button type="button" onClick={() => void locations.refetch()}>
                    Retry
                  </button>
                </p>
              ) : !runner.canDefault &&
                !privateRunners?.length &&
                !locations.isLoading &&
                (runner.data || runner.isError) ? (
                <p role="alert">
                  Connect a <Link to="/dashboard/locations">private runner</Link> to schedule this suite.
                </p>
              ) : (
                <p>Runs use the suite’s saved execution settings.</p>
              )}
              {!runner.hosted && (
                <details>
                  <summary>Webhook alerts</summary>
                  <label>
                    <span>
                      Webhook URL <small>Optional</small>
                    </span>
                    <input
                      className="sc-field"
                      aria-label="Webhook URL"
                      type="url"
                      name="webhookUrl"
                      autoComplete="off"
                      onInvalid={(event) => event.currentTarget.closest("details")?.setAttribute("open", "")}
                      pattern="https?://.+"
                      placeholder="https://example.com/hooks/alerts"
                    />
                  </label>
                </details>
              )}
              <label className="sc-editor-check">
                <input type="checkbox" name="paused" /> Start paused
              </label>
            </>
          )}
        </fieldset>
        <footer>
          {save.error && <p role="alert">{save.error.message}</p>}
          <button type="button" className="sc-button" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button type="submit" className="sc-button sc-primary" disabled={!canSave || save.isPending}>
            {save.isPending ? "Saving…" : schedule ? "Save changes" : "Create schedule"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
