import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PlatformCheck } from "@/lib/codegen/platform-checks";
import { fetchJson } from "@/lib/fetch-json";

type Target = {
  id: string;
  label: string;
  framework: string;
  language: string;
  browsers?: string[];
  buildTools?: string[];
};
type ExportFile = { path: string; content: string; editable?: boolean };
type ExportIssue = { code?: string; message: string; severity?: string; stepId?: string; stepIndex?: number };
type Preview = {
  generationId: string;
  definitionHash: string;
  files: ExportFile[];
  issues: ExportIssue[];
  warnings: string[];
  commands: string[];
  canExport: boolean;
  manifest?: unknown;
  platformChecks?: PlatformCheck[];
};
const input =
  "w-full min-w-0 rounded-lg border border-white/10 bg-[#080d14] px-3 py-2.5 text-sm text-slate-200 outline-none focus:border-cyan-300/70 disabled:opacity-50";
const button =
  "rounded-lg bg-cyan-300 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-35";
const secondary =
  "rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-300 hover:bg-white/5 disabled:opacity-35";
const names: Record<string, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
  java: "Java",
  php: "PHP",
  playwright: "Playwright",
  cypress: "Cypress",
  selenium: "Selenium",
  pest: "Pest",
  phpunit: "PHPUnit",
  maven: "Maven",
  gradle: "Gradle",
  chromium: "Chromium",
  firefox: "Firefox",
  webkit: "WebKit",
};
const pretty = (value: string) => names[value] || value;
function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor={id} className="text-xs text-slate-400">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
async function jsonPost<T>(path: string, body: unknown) {
  return fetchJson<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function CheckList({ checks }: { checks: PlatformCheck[] }) {
  return (
    <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {checks.map((check) => (
        <div key={check.code} className="border-l-2 border-amber-200/40 pl-3">
          <dt className="text-sm font-semibold text-slate-100">{check.label}</dt>
          <dd className="mt-1 text-xs leading-5 text-slate-300">{check.description}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function AutomationExportDialog({
  flowId,
  flowName,
  onClose,
  editable = true,
}: {
  flowId: string;
  flowName: string;
  onClose: () => void;
  editable?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    headingId = useId();
  const targets = useQuery({
    queryKey: ["automation", "targets", flowId],
    staleTime: 0,
    queryFn: () => fetchJson<{ targets: Target[]; platformChecks?: PlatformCheck[] }>("/api/automation/targets"),
  });
  const environments = useQuery({
    queryKey: ["automation", "environments", flowId],
    queryFn: () => fetchJson<Array<{ id: string; name: string; label: string }>>("/api/environments"),
  });
  const [environmentId, setEnvironmentId] = useState("");
  const [actionsOnly, setActionsOnly] = useState(false),
    actionsOnlyId = useId();
  const [targetId, setTargetId] = useState(""),
    [targetUrl, setTargetUrl] = useState(""),
    [browser, setBrowser] = useState("chromium"),
    [buildTool, setBuildTool] = useState(""),
    [preview, setPreview] = useState<Preview | null>(null),
    [files, setFiles] = useState<ExportFile[]>([]),
    [activeFile, setActiveFile] = useState(""),
    [view, setView] = useState<"files" | "manifest" | "guide">("files"),
    [downloaded, setDownloaded] = useState(false);
  const list = targets.data?.targets || [],
    selected = list.find((item) => item.id === targetId) || list[0];
  const selectedBrowser = selected?.browsers?.includes(browser) ? browser : selected?.browsers?.[0];
  const selectedBuild = selected?.buildTools?.includes(buildTool) ? buildTool : selected?.buildTools?.[0];
  const options = (compatible: boolean) => ({
    target: selected?.id,
    ...(targetUrl.trim() ? { targetUrl: targetUrl.trim() } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(selectedBrowser ? { browser: selectedBrowser } : {}),
    ...(selectedBuild ? { buildTool: selectedBuild } : {}),
    ...(compatible ? { includePlatformPolicies: false } : {}),
  });
  const generate = useMutation({
    mutationFn: (config: ReturnType<typeof options>) =>
      jsonPost<Preview>(`/api/automation/flows/${flowId}/preview`, config),
    onSuccess(result) {
      setPreview(result);
      setFiles(result.files);
      setActiveFile(result.files[0]?.path ?? "");
      setView("files");
      setDownloaded(false);
    },
  });
  const download = useMutation({
    mutationFn: async () => {
      if (!preview?.canExport || !selected || !generate.variables)
        throw new Error("Generate a supported preview before downloading.");
      const response = await fetch(`/api/automation/flows/${flowId}/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...generate.variables,
          generationId: preview.generationId,
          expectedDefinitionHash: preview.definitionHash,
          files: files.map(({ path, content }) => ({ path, content })),
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "The project bundle could not be generated.");
      }
      const blob = await response.blob(),
        objectUrl = URL.createObjectURL(blob),
        link = document.createElement("a");
      const header = response.headers.get("Content-Disposition"),
        match = header?.match(/filename="?([^";]+)"?/i);
      link.href = objectUrl;
      link.download = match?.[1]?.replace(/[^A-Za-z0-9._-]/g, "_") || `testimprint-${selected.id}.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    },
    onSuccess: () => setDownloaded(true),
  });
  const busy = generate.isPending || download.isPending;
  function reset() {
    generate.reset();
    download.reset();
    setPreview(null);
    setFiles([]);
    setDownloaded(false);
  }
  function requestPreview(compatible: boolean) {
    if (busy || !editable || !selected) return;
    // Pass the choice directly so the first click uses the intended scope.
    setActionsOnly(compatible);
    reset();
    generate.mutate(options(compatible));
  }
  // The frozen definition takes precedence over the initial workspace summary.
  const checks = preview?.platformChecks ?? targets.data?.platformChecks ?? [];
  const issues = preview?.issues ?? [];
  const policyOnly =
    !!preview && !preview.canExport && issues.length > 0 && issues.every((issue) => issue.code === "PLATFORM_POLICIES");
  const blocked = !!preview && !preview.canExport && !policyOnly;
  const offerCompatible = editable && !actionsOnly && (policyOnly || (!preview && checks.length > 0));
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  const current = files.find((file) => file.path === activeFile),
    original = preview?.files.find((file) => file.path === activeFile);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[94dvh] w-[calc(100%_-_24px)] max-w-[1040px] overflow-y-auto rounded-2xl border border-white/15 bg-[#0a1018] p-0 text-slate-200 shadow-2xl backdrop:bg-black/75"
    >
      <header className="flex items-start justify-between gap-4 border-b border-white/10 px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h2 id={headingId} className="font-display text-xl font-semibold text-white">
            Export automation
          </h2>
          <p className="mt-1 break-words text-sm text-slate-400">{flowName}</p>
        </div>
        <button autoFocus type="button" onClick={onClose} className={secondary} aria-label="Close automation export">
          Close
        </button>
      </header>
      <div className="space-y-4 px-4 py-5 sm:px-6">
        {!editable && (
          <p className="rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-200">
            Generating and downloading projects requires permission to edit flows.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Framework">
            {(id) => (
              <select
                id={id}
                aria-label="Framework"
                className={input}
                disabled={busy || !selected}
                value={selected?.framework || ""}
                onChange={(event) => {
                  const next = list.find((item) => item.framework === event.target.value);
                  setTargetId(next?.id || "");
                  reset();
                }}
              >
                <option value="" disabled>
                  Choose framework
                </option>
                {[...new Set(list.map((item) => item.framework))].map((value) => (
                  <option key={value} value={value}>
                    {pretty(value)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Language">
            {(id) => (
              <select
                id={id}
                aria-label="Language"
                className={input}
                disabled={busy || !selected}
                value={selected?.language || ""}
                onChange={(event) => {
                  setTargetId(
                    list.find((item) => item.framework === selected?.framework && item.language === event.target.value)
                      ?.id || "",
                  );
                  reset();
                }}
              >
                {[
                  ...new Set(
                    list.filter((item) => item.framework === selected?.framework).map((item) => item.language),
                  ),
                ].map((value) => (
                  <option key={value} value={value}>
                    {pretty(value)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Browser">
            {(id) => (
              <select
                id={id}
                aria-label="Browser"
                className={input}
                disabled={busy || !selected?.browsers?.length}
                value={selectedBrowser || ""}
                onChange={(event) => {
                  setBrowser(event.target.value);
                  reset();
                }}
              >
                {!selected?.browsers?.length && <option value="">Not required</option>}
                {selected?.browsers?.map((value) => (
                  <option key={value} value={value}>
                    {pretty(value)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Build tool">
            {(id) => (
              <select
                id={id}
                aria-label="Build tool"
                className={input}
                disabled={busy || !selected?.buildTools?.length}
                value={selectedBuild || ""}
                onChange={(event) => {
                  setBuildTool(event.target.value);
                  reset();
                }}
              >
                {!selected?.buildTools?.length && <option value="">Not required</option>}
                {selected?.buildTools?.map((value) => (
                  <option key={value} value={value}>
                    {pretty(value)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Project type">
            {(id) => (
              <select
                id={id}
                aria-label="Project type"
                className={input}
                value={selected?.id || ""}
                disabled={busy || !selected}
                onChange={(event) => {
                  setTargetId(event.target.value);
                  reset();
                }}
              >
                {list
                  .filter((item) => item.framework === selected?.framework && item.language === selected?.language)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
              </select>
            )}
          </Field>
          <Field label="Environment variables">
            {(id) => (
              <select
                id={id}
                aria-label="Environment variables"
                className={input}
                value={environmentId}
                disabled={busy}
                onChange={(event) => {
                  setEnvironmentId(event.target.value);
                  reset();
                }}
              >
                <option value="">Use generated variable references</option>
                {environments.data?.map((environment) => (
                  <option value={environment.id} key={environment.id}>
                    {environment.label || environment.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Target URL (optional)">
          {(id) => (
            <input
              id={id}
              type="url"
              className={input}
              placeholder="https://staging.example.test"
              value={targetUrl}
              disabled={busy}
              onChange={(event) => {
                setTargetUrl(event.target.value);
                reset();
              }}
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label
            htmlFor={actionsOnlyId}
            className="flex min-w-0 cursor-pointer items-start gap-2.5 text-sm text-slate-200"
          >
            <input
              id={actionsOnlyId}
              aria-label="Export actions and assertions only"
              aria-describedby={actionsOnlyId + "-hint"}
              type="checkbox"
              checked={actionsOnly}
              disabled={busy || !editable}
              onChange={(event) => {
                setActionsOnly(event.target.checked);
                reset();
              }}
              className="mt-0.5 size-4 shrink-0 rounded accent-cyan-300"
            />
            <span>
              Export actions and assertions only
              <span id={actionsOnlyId + "-hint"} className="mt-0.5 block text-xs text-slate-400">
                {actionsOnly
                  ? "TestImprint still applies workspace policies to imported results."
                  : "Leave unchecked to verify the full flow, including workspace checks."}
              </span>
            </span>
          </label>
          <button
            type="button"
            disabled={busy || !selected || !editable}
            className={offerCompatible ? secondary : button}
            onClick={() => requestPreview(actionsOnly)}
          >
            {generate.isPending ? "Preparing preview…" : "Generate project preview"}
          </button>
        </div>
        {(targets.error || generate.error || download.error) && (
          <p role="alert" className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-sm text-rose-200">
            {targets.error?.message || generate.error?.message || download.error?.message}
          </p>
        )}
        {(checks.length > 0 || policyOnly) && !preview?.canExport && !blocked && (
          <section
            aria-labelledby={headingId + "-checks"}
            className="rounded-xl border border-amber-200/20 bg-amber-200/[0.035] p-4 sm:p-5"
          >
            <div className="flex items-center gap-2">
              <svg
                viewBox="0 0 24 24"
                className="size-5 shrink-0 text-amber-200"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 3 4 6v5c0 5.5 4.5 8.5 8 10 3.5-1.5 8-4.5 8-10V6l-8-3Zm-3.2 8.9 2.1 2.1 4.3-4.5"
                />
              </svg>
              <h3
                id={headingId + "-checks"}
                aria-live="polite"
                className="font-display text-base font-semibold text-amber-100"
              >
                {policyOnly ? "Full export needs TestImprint" : "Workspace checks stay in TestImprint"}
              </h3>
            </div>
            <p className="mt-1.5 text-sm leading-5 text-slate-300">
              {policyOnly
                ? "Your steps are compatible. The standalone project can’t perform these workspace checks."
                : "You can preview actions and assertions separately. The standalone project can’t perform these checks."}
            </p>
            {checks.length > 0 && <CheckList checks={checks} />}
            {offerCompatible && (
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-white/10 pt-4">
                <button
                  type="button"
                  className={button}
                  disabled={busy || !selected}
                  aria-describedby={headingId + "-shortcut"}
                  onClick={() => requestPreview(true)}
                >
                  Export compatible steps
                </button>
                <p id={headingId + "-shortcut"} className="min-w-0 flex-1 basis-52 text-xs leading-5 text-slate-300">
                  Preview actions and assertions only. Your saved flow and workspace settings stay unchanged.
                </p>
              </div>
            )}
          </section>
        )}
        {blocked && (
          <section role="alert" className="rounded-xl border border-rose-300/20 bg-rose-300/5 p-4">
            <h3 className="text-sm font-semibold text-rose-100">This target cannot represent the complete flow</h3>
            <p className="mt-1 text-sm text-slate-300">
              Choose a different target or update the flow. Unsupported steps won’t be skipped.
            </p>
            <ul className="mt-3 space-y-2 text-sm leading-5 text-rose-200">
              {issues
                .filter((issue) => issue.code !== "PLATFORM_POLICIES")
                .map((issue, index) => (
                  <li key={index} className="break-words">
                    {issue.stepIndex !== undefined && <strong className="mr-2">Step {issue.stepIndex + 1}</strong>}
                    {issue.message}
                  </li>
                ))}
            </ul>
            {checks.length > 0 && (
              <p className="mt-3 text-xs leading-5 text-slate-300">
                TestImprint also handles {checks.map((check) => check.label.toLowerCase()).join(", ")}.
              </p>
            )}
          </section>
        )}
        {preview?.canExport && (
          <>
            <section className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div role="status">
                  <h3 className="text-sm font-semibold text-emerald-200">Ready for review and download</h3>
                  <p className="mt-1 text-xs text-slate-300">
                    {files.length} {files.length === 1 ? "file" : "files"} · {selected?.label}
                    {actionsOnly && " · Actions and assertions only"}
                  </p>
                </div>
                <button type="button" className={button} disabled={busy || !editable} onClick={() => download.mutate()}>
                  {download.isPending ? "Building ZIP…" : "Download project ZIP"}
                </button>
              </div>
              {actionsOnly && checks.length > 0 && (
                <p className="mt-2 text-xs leading-5 text-amber-100">
                  Checks kept in TestImprint · {checks.map((check) => check.label).join(" · ")}
                </p>
              )}
              {preview.warnings.length > 0 && (
                <details className="mt-2 text-xs leading-5 text-slate-300">
                  <summary className="cursor-pointer font-medium text-slate-200">
                    Export notes ({preview.warnings.length})
                  </summary>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {preview.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                </details>
              )}
              {downloaded && (
                <p role="status" className="mt-2 text-xs text-emerald-300">
                  Project ZIP downloaded. The flow in TestImprint is unchanged.
                </p>
              )}
            </section>
            <div
              role="tablist"
              aria-label="Export preview sections"
              className="flex flex-wrap gap-1 border-b border-white/10"
            >
              {(["files", "manifest", "guide"] as const).map((value) => (
                <button
                  role="tab"
                  aria-selected={view === value}
                  key={value}
                  className={`border-b-2 px-2 py-3 text-xs sm:px-4 ${view === value ? "border-cyan-300 text-cyan-200" : "border-transparent text-slate-500"}`}
                  onClick={() => setView(value)}
                >
                  {value === "files" ? "Project files" : value === "manifest" ? "Manifest" : "Run & report"}
                </button>
              ))}
            </div>
            {view === "files" && (
              <div className="grid min-w-0 gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
                <nav
                  aria-label="Generated project files"
                  className="max-h-80 space-y-1 overflow-auto rounded-xl border border-white/10 p-2"
                >
                  {files.map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => setActiveFile(file.path)}
                      aria-current={activeFile === file.path ? "true" : undefined}
                      className={`w-full break-all rounded-lg px-3 py-2 text-left font-mono text-[11px] ${activeFile === file.path ? "bg-cyan-300/10 text-cyan-200" : "text-slate-500 hover:bg-white/5"}`}
                    >
                      {file.path}
                      {file.content !== preview.files.find((item) => item.path === file.path)?.content && " *"}
                    </button>
                  ))}
                </nav>
                <div className="min-w-0 space-y-3">
                  {current ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="break-all font-mono text-xs text-slate-400">{current.path}</p>
                        <button
                          className={secondary}
                          disabled={busy || !original || current.content === original.content}
                          onClick={() =>
                            setFiles((values) =>
                              values.map((file) => (file.path === current.path && original ? { ...original } : file)),
                            )
                          }
                        >
                          Reset file
                        </button>
                      </div>
                      <Field label={`File content: ${current.path}`}>
                        {(id) => (
                          <textarea
                            id={id}
                            aria-label={`File content: ${current.path}`}
                            spellCheck={false}
                            rows={19}
                            className={`${input} resize-y font-mono text-[11px] leading-6`}
                            readOnly={!editable || current.editable === false || busy}
                            value={current.content}
                            onChange={(event) =>
                              setFiles((values) =>
                                values.map((file) =>
                                  file.path === current.path ? { ...file, content: event.target.value } : file,
                                ),
                              )
                            }
                          />
                        )}
                      </Field>
                    </>
                  ) : (
                    <p className="py-8 text-xs text-slate-500">
                      Resolve the blocking issues to generate files for this target.
                    </p>
                  )}
                </div>
              </div>
            )}
            {view === "manifest" && (
              <pre className="max-h-[480px] overflow-auto whitespace-pre-wrap break-all rounded-xl border border-white/10 bg-black/20 p-4 font-mono text-xs leading-6 text-slate-400">
                {JSON.stringify(preview.manifest || { definitionHash: preview.definitionHash }, null, 2)}
              </pre>
            )}
            {view === "guide" && (
              <div className="space-y-4 rounded-xl border border-white/10 p-5 text-sm leading-7 text-slate-400">
                <p>
                  Extract the project ZIP and follow its README to install the selected framework and run the tests.
                  Review the generated configuration, environment example, and manifest before running it against your
                  application.
                </p>
                {preview.commands?.length > 0 && (
                  <pre className="overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-4 font-mono text-xs leading-6">
                    {preview.commands.join("\n")}
                  </pre>
                )}
                <p>
                  Put credentials in your local or CI secret environment variables. Generated files use variable
                  references; avoid embedding credentials in edited source files.
                </p>
                <p>
                  Publish the resulting JUnit XML in{" "}
                  <a href="/dashboard/settings?tab=reporters" className="text-cyan-200 underline">
                    Settings → Reporters
                  </a>
                  , or use the upload guide shipped with the project. Imported skips remain skipped in the result
                  history.
                </p>
              </div>
            )}
            <p className="border-t border-white/10 pt-3 text-xs leading-5 text-slate-400">
              Flow version <span className="font-mono">{preview.definitionHash.slice(0, 12)}</span> · Generate a new
              preview if the flow or export options change.
            </p>
          </>
        )}
      </div>
    </dialog>
  );
}
