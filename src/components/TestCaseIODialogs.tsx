import { useProjects, useDraftProject, ProjectSelect } from "@/components/Projects";
import { can } from "@/lib/permissions";
import { useAuth } from "@/lib/auth";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { suitesQueryOptions } from "@/lib/api";
import { QaseImportPanel } from "./qase/QaseImportPanel";

import { caseFormatOptions, isCaseFormat } from "@/lib/case-formats";
import { CaseFilesImport } from "./CaseFilesImport";

type SourceMeta = {
  id: string;
  label: string;
  formats: string;
  status: "ready" | "stub";
};

const EXPORT_FORMATS: Array<{
  id: string;
  label: string;
  status: "ready" | "stub";
  hint?: string;
}> = [
  { id: "json", label: "JSON", status: "ready" },
  { id: "csv", label: "CSV", status: "ready" },
  ...caseFormatOptions,
  { id: "xlsx", label: "XLSX", status: "stub", hint: "Coming soon" },
  { id: "pdf", label: "PDF", status: "stub", hint: "Coming soon" },
  { id: "html", label: "HTML", status: "stub", hint: "Coming soon" },
];

/* ── Export ────────────────────────────────────────────────────────────── */

export function ExportDialog({
  selectedIds,
  onClose,
}: {
  selectedIds: string[];
  onClose: () => void;
}) {
  const { data: suites = [] } = useQuery(suitesQueryOptions());
  const { projectId } = useProjects();
  const [format, setFormat] = useState<string>("json");
  const [suiteId, setSuiteId] = useState<string>("");
  const [filteredOnly, setFilteredOnly] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const formatMeta = EXPORT_FORMATS.find((f) => f.id === format);
  const ready = formatMeta?.status === "ready";

  async function startExport() {
    if (!ready) return;
    setError(null);
    setDownloading(true);
    try {
      const params = new URLSearchParams();
      params.set("format", format);
      if (projectId !== undefined) params.set("projectId", projectId ?? "none");
      if (suiteId) params.set("suiteId", suiteId);
      if (filteredOnly && selectedIds.length > 0) {
        params.set("ids", selectedIds.join(","));
      }
      const res = await fetch(`/api/test-cases/io/export?${params.toString()}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      // Trigger a browser download by linking to a blob URL. Using
      // `download` on an <a> avoids navigating away from the page.
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromHeaders(res, format);
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <ModalShell title="Export test cases" onClose={onClose}>
      <div className="space-y-5">
        <div>
          <label htmlFor="export-format" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Export format
          </label>
          <select
            id="export-format"
            value={format}
            onChange={(e) => setFormat(e.target.value)}
            className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
          >
            {EXPORT_FORMATS.map((f) => (
              <option
                key={f.id}
                value={f.id}
                disabled={f.status === "stub"}
                className="bg-slate-900 text-white"
              >
                {f.label}
                {f.status === "stub" ? "  (coming soon)" : ""}
              </option>
            ))}
          </select>
          {isCaseFormat(format) && (
            <p className="mt-2 text-xs leading-5 text-slate-300">
              {format === "junit" || format === "xunit"
                ? "Exports case definitions marked skipped. Run history is excluded."
                : "Downloads skipped test templates with case details and steps. Implement each test before enabling it. Original scripts are excluded."}
            </p>
          )}
          {!ready && (
            <p className="mt-1 text-[11px] text-amber-300">
              {formatMeta?.hint ?? "This format is on the roadmap."} For now, JSON or CSV.
            </p>
          )}
        </div>

        <div>
          <label htmlFor="export-suite" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Select suite
          </label>
          <select
            id="export-suite"
            value={suiteId}
            onChange={(e) => setSuiteId(e.target.value)}
            className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
          >
            <option value="" className="bg-slate-900 text-white">All test cases</option>
            {suites.map((s) => (
              <option key={s.id} value={s.id} className="bg-slate-900 text-white">
                {s.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-slate-500">
            Includes direct suite members and cases linked through flows.
          </p>
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={filteredOnly}
            onChange={(e) => setFilteredOnly(e.target.checked)}
            disabled={selectedIds.length === 0}
            className="h-4 w-4 rounded border-white/20 bg-slate-900 accent-cyan-500"
          />
          Limit to cases shown in the list
          {selectedIds.length > 0 && (
            <span className="ml-1 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
              {selectedIds.length}
            </span>
          )}
        </label>

        {error && (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}
      </div>

      <DialogFooter
        primaryLabel={downloading ? "Exporting…" : "Export"}
        primaryDisabled={!ready || downloading}
        onPrimary={startExport}
        onClose={onClose}
      />
    </ModalShell>
  );
}

function filenameFromHeaders(res: Response, format: string): string {
  const cd = res.headers.get("content-disposition") || "";
  const m = cd.match(/filename="([^"]+)"/);
  if (m) return m[1];
  return `testimprint-test-cases.${format}`;
}

/* ── Import ────────────────────────────────────────────────────────────── */

export type ImportSummary = {
  moved?: number;
  suitesCreated?: number;
  sourceType: string;
  created: number;
  replaced: number;
  skipped: number;
  total: number;
  errors: Array<{ index: number; title: string; message: string }>;
};

export function ImportDialog({
  initialSource = "testimprint-json",
  onClose,
  onImported,
}: {
  initialSource?: "qase" | "testimprint-json";
  onClose: () => void;
  onImported: () => void;
}) {
  const { user } = useAuth();
  const editable = can(user?.activeWorkspace, "cases:write");
  const [targetProjectId, setTargetProjectId] = useDraftProject();
  const [sources, setSources] = useState<SourceMeta[]>([]);
  const [sourceType, setSourceType] = useState<string>(initialSource);
  const [replaceMatching, setReplaceMatching] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Pull the list of supported sources from the server. Lets us add new
  // adapters without touching the dialog code.
  useEffect(() => {
    fetch("/api/test-cases/io/sources")
      .then((r) => {
        if (!r.ok) throw new Error("Could not load import sources.");
        return r.json();
      })
      .then((b: { sources: SourceMeta[] }) => setSources(b.sources))
      .catch(() => {
        // Keep the direct Qase link usable if the source catalog is unavailable.
        setSources([
          { id: "testimprint-json", label: "TestImprint (native JSON)", formats: "JSON", status: "ready" },
          { id: "csv", label: "Generic CSV", formats: "CSV", status: "ready" },
          ...caseFormatOptions,
          { id: "qase", label: "Qase", formats: "API", status: "ready" },
          { id: "testrail", label: "TestRail", formats: "API", status: "ready" },
        ]);
      });
  }, []);

  const meta = sources.find((s) => s.id === sourceType);
  const ready = meta?.status === "ready";
  const hasOwnPanel = isCaseFormat(sourceType) || sourceType === "testrail" || sourceType === "qase";

  function chooseSource(next: string) {
    setError(null);
    setFile(null);
    setReplaceMatching(false);
    setSourceType(next);
  }

  async function startImport() {
    if (!file) {
      setError("Choose a file first.");
      return;
    }
    setError(null);
    setSubmitting(true);
    setSummary(null);
    try {
      const fileContent = await file.text();
      const res = await fetch("/api/test-cases/io/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceType, fileContent, replaceMatching, targetProjectId: ["testimprint-json", "csv"].includes(sourceType) ? targetProjectId : undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setSummary(body as ImportSummary);
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (summary) {
    return (
      <ModalShell title="Import complete" onClose={onClose}>
        <div className="space-y-3 text-sm">
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
            <span className="font-bold text-emerald-300">{summary.created} created</span>
            {!!summary.moved && <span className="ml-2">{summary.moved} moved between projects</span>}
            {summary.replaced > 0 && (
              <span className="ml-2 text-cyan-300">{summary.replaced} replaced</span>
            )}
            {summary.skipped > 0 && (
              <span className="ml-2 text-slate-400">{summary.skipped} skipped</span>
            )}
            <span className="ml-2 text-slate-400">of {summary.total} cases</span>
            {!!summary.suitesCreated && <p className="mt-2 text-sm text-slate-300">{summary.suitesCreated} {summary.suitesCreated === 1 ? "suite" : "suites"} created</p>}
          </div>
          {summary.errors.length > 0 && (
            <details className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
              <summary className="cursor-pointer text-xs font-bold text-amber-300">
                {summary.errors.length} row{summary.errors.length === 1 ? "" : "s"} failed
              </summary>
              <ul className="mt-2 max-h-40 overflow-y-auto space-y-1 text-[11px] text-amber-200">
                {summary.errors.map((e, i) => (
                  <li key={i} className="font-mono">
                    Row {e.index + 1} ({e.title}): {e.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <DialogFooter
          primaryLabel="Done"
          primaryDisabled={false}
          onPrimary={onClose}
          onClose={onClose}
          hideCancel
        />
      </ModalShell>
    );
  }

  const sourcePicker = (
    <select
      id="import-source"
      value={sourceType}
      disabled={submitting}
      onChange={(e) => chooseSource(e.target.value)}
      aria-label="Source type"
      className="w-full min-w-0 rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
    >
      {!sources.length && sourceType === "qase" && <option value="qase">Qase</option>}
      {sources.map((s) => (
        <option key={s.id} value={s.id} className="bg-slate-900 text-white">
          {s.label}
          {s.status === "stub" ? "  (coming soon)" : ""}
        </option>
      ))}
    </select>
  );
  const qase = sourceType === "qase" && editable;
  if (qase) return (
    <ModalShell title="Import test cases" onClose={onClose} picker={sourcePicker} busy={submitting}>
      <QaseImportPanel busy={submitting} setBusy={setSubmitting} onClose={onClose} onImported={onImported}
        onComplete={result => { setSummary(result); onImported(); }} />
    </ModalShell>
  );

  return (
    <ModalShell title="Import test cases" onClose={onClose} wide={sourceType === "qase" || isCaseFormat(sourceType)} busy={submitting}>
      <div className="space-y-4">
        {editable && !hasOwnPanel && <button type="button" disabled={submitting}
          onClick={() => chooseSource("playwright")}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-cyan-300/20 bg-cyan-400/5 p-3 text-left text-sm font-semibold text-cyan-200 hover:bg-cyan-400/10">
          <span>Import test files<span className="mt-1 block text-xs font-normal text-slate-400">Playwright, pytest, .NET, Cypress and XML.</span></span>
          <span aria-hidden="true">→</span>
        </button>}
        {editable && !hasOwnPanel && <button type="button" disabled={submitting}
          onClick={() => chooseSource("qase")}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-cyan-300/20 bg-cyan-400/5 p-3 text-left text-sm font-semibold text-cyan-200 hover:bg-cyan-400/10">
          <span>Import from Qase<span className="mt-1 block text-xs font-normal text-slate-400">Choose cases directly from a connected project.</span></span>
          <span aria-hidden="true">→</span>
        </button>}

        <div>
          <label htmlFor="import-source" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Source type
          </label>
          {sourcePicker}
          {["testimprint-json", "csv", "testrail"].includes(sourceType) && <label className="mt-4 grid gap-2 text-xs">
            Destination project
            <ProjectSelect value={targetProjectId} onChange={setTargetProjectId} preserve={() => setTargetProjectId(undefined)} />
            {replaceMatching && targetProjectId !== undefined && "Matching external IDs will move to this project."}
          </label>}
          {meta && sourceType !== "qase" && (
            <p className="mt-1 text-[11px] text-slate-500">
              Supported formats: {meta.formats}
              {sourceType === "csv" && <a href="/docs/test-case-import#csv-format" className="ml-2 text-cyan-300 hover:underline">CSV format reference →</a>}
              {!ready && (
                <span className="ml-2 text-amber-300">
                  · adapter not built yet — use Generic CSV in the meantime
                </span>
              )}
            </p>
          )}
        </div>

        {!editable ? (
          <p className="text-sm text-slate-300">Importing cases requires permission to edit test cases.</p>
        ) : isCaseFormat(sourceType) ? (
          <CaseFilesImport
            key={user?.activeWorkspace?.id + "-" + sourceType}
            format={sourceType}
            canManageSuites={can(user?.activeWorkspace, "suites:write")}
            busy={submitting}
            setBusy={setSubmitting}
            onComplete={(result) => {
              setSummary(result);
              onImported();
            }}
          />
        ) : sourceType === "testrail" ? (
          <TestRailPanel
            targetProjectId={targetProjectId}
            replaceMatching={replaceMatching}
            onReplaceMatchingChange={setReplaceMatching}
            onComplete={(s) => {
              setSummary(s);
              onImported();
            }}
          />
        ) : (
          <>
            <div key={sourceType}>
              <label className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
                Upload file <span className="text-rose-400">*</span>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-white/10"
                >
                  Choose a file
                </button>
                <span className="truncate text-xs text-slate-400">
                  {file?.name ?? "No file selected"}
                </span>
                <input
                  ref={fileRef}
                  type="file"
                  aria-label="Test cases import file"
                  accept=".json,.csv,.xml,.txt,application/json,text/csv,text/xml"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={replaceMatching}
                onChange={(e) => setReplaceMatching(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 bg-slate-900 accent-cyan-500"
              />
              Replace matching test cases
              <span className="ml-1 text-[11px] text-slate-500">
                (matches by id, falling back to title)
              </span>
            </label>

            {error && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {error}
              </p>
            )}
          </>
        )}
      </div>

      {editable && !hasOwnPanel && (
        <DialogFooter
          primaryLabel={submitting ? "Importing…" : "Import test cases"}
          primaryDisabled={submitting || !file}
          onPrimary={startImport}
          onClose={onClose}
        />
      )}
      {(!editable || hasOwnPanel) && (
        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
          >
            Cancel
          </button>
        </div>
      )}
    </ModalShell>
  );
}

/* ── TestRail panel ────────────────────────────────────────────────────── */

type TrProject = { id: number; name: string; suite_mode: 1 | 2 | 3; is_completed: boolean };
type TrSuite = { id: number; name: string };

function TestRailPanel({
  targetProjectId,
  replaceMatching,
  onReplaceMatchingChange,
  onComplete,
}: {
  targetProjectId?: string | null;
  replaceMatching: boolean;
  onReplaceMatchingChange: (v: boolean) => void;
  onComplete: (summary: ImportSummary) => void;
}) {
  const [stage, setStage] = useState<"creds" | "pick" | "importing">("creds");
  const [url, setUrl] = useState("");
  const [email, setEmail] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [projects, setProjects] = useState<TrProject[]>([]);
  const [projectId, setProjectId] = useState<number | null>(null);
  const [suites, setSuites] = useState<TrSuite[]>([]);
  const [suiteId, setSuiteId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const creds = { url: url.trim(), email: email.trim(), apiKey: apiKey.trim() };

  async function connect() {
    if (!creds.url || !creds.email || !creds.apiKey) {
      setError("All three fields are required.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/test-cases/io/testrail/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(creds),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setProjects(body.projects);
      setStage("pick");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connect failed");
    } finally {
      setBusy(false);
    }
  }

  // When the project changes, fetch its suites so single-suite-mode (1)
  // projects auto-select the only suite, and multi-suite-mode (3) projects
  // expose a picker. suite_mode 2 is single-suite + baselines (rare).
  async function loadSuites(pid: number) {
    setSuites([]);
    setSuiteId(null);
    try {
      const res = await fetch("/api/test-cases/io/testrail/suites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...creds, projectId: pid }),
      });
      const body = await res.json();
      if (res.ok && Array.isArray(body.suites)) {
        setSuites(body.suites);
        // Auto-select if there's exactly one suite — typical for single-
        // suite-mode projects, where the user shouldn't have to pick.
        if (body.suites.length === 1) setSuiteId(body.suites[0].id);
      }
    } catch {
      // Suites are optional; failing to fetch them just means no picker.
    }
  }

  async function runImport() {
    if (!projectId) {
      setError("Pick a project first.");
      return;
    }
    setError(null);
    setStage("importing");
    setBusy(true);
    try {
      const res = await fetch("/api/test-cases/io/testrail/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...creds,
          projectId,
          suiteId: suiteId ?? undefined,
          targetProjectId,
          replaceMatching,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      onComplete(body as ImportSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
      setStage("pick");
    } finally {
      setBusy(false);
    }
  }

  if (stage === "creds") {
    return (
      <div className="space-y-3">
        <div>
          <label htmlFor="tr-url" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            TestRail URL
          </label>
          <input
            id="tr-url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://acme.testrail.io"
            autoComplete="url"
            className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
          />
        </div>
        <div>
          <label htmlFor="tr-email" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Email
          </label>
          <input
            id="tr-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
          />
        </div>
        <div>
          <label htmlFor="tr-api-key" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            API key
          </label>
          <input
            id="tr-api-key"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Generate in TestRail → My Settings → API Keys"
            autoComplete="off"
            className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 font-mono"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Credentials are sent over once per import and never stored.
          </p>
        </div>
        {error && (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={connect}
          disabled={busy}
          className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
        >
          {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="tr-project" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
          Project
        </label>
        <select
          id="tr-project"
          value={projectId ?? ""}
          onChange={(e) => {
            const pid = Number.parseInt(e.target.value, 10);
            setProjectId(pid);
            if (Number.isFinite(pid)) loadSuites(pid);
          }}
          className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
        >
          <option value="" className="bg-slate-900">Select a project…</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id} className="bg-slate-900">
              {p.name}
              {p.is_completed ? " (completed)" : ""}
            </option>
          ))}
        </select>
      </div>

      {suites.length > 1 && (
        <div>
          <label htmlFor="tr-suite" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Suite
          </label>
          <select
            id="tr-suite"
            value={suiteId ?? ""}
            onChange={(e) => {
              const sid = Number.parseInt(e.target.value, 10);
              setSuiteId(Number.isFinite(sid) ? sid : null);
            }}
            className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-500/50"
          >
            <option value="" className="bg-slate-900">All suites</option>
            {suites.map((s) => (
              <option key={s.id} value={s.id} className="bg-slate-900">
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
        <input
          type="checkbox"
          checked={replaceMatching}
          onChange={(e) => onReplaceMatchingChange(e.target.checked)}
          className="h-4 w-4 rounded border-white/20 bg-slate-900 accent-cyan-500"
        />
        Replace matching test cases
        <span className="ml-1 text-[11px] text-slate-500">
          (matched by TestRail case id)
        </span>
      </label>

      {error && (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={runImport}
        disabled={busy || !projectId}
        className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
      >
        {stage === "importing" ? "Importing…" : "Import test cases"}
      </button>
    </div>
  );
}

/* ── Shared shell ──────────────────────────────────────────────────────── */

function ModalShell({
  title,
  onClose,
  children,
  wide = false,
  picker,
  busy = false,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  picker?: React.ReactNode;
  busy?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/80 backdrop-blur-sm p-4"
      onClick={busy ? undefined : onClose}
      onKeyDown={event => { if (!busy && event.key === "Escape") onClose(); }}
      role="dialog"
      aria-label={title}
      aria-modal="true"
      aria-busy={busy}
    >
      <div
        className={"w-full min-w-0 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-obsidian p-4 sm:p-6 shadow-[0_24px_80px_rgba(0,0,0,0.6)] " + (picker ? "flex max-w-4xl flex-col has-[[data-qase-picker]]:h-[min(52rem,calc(100dvh-2rem))]" : wide ? "max-w-2xl" : "max-w-md")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={"flex shrink-0 items-center justify-between gap-2 " + (picker ? "mb-4" : "mb-5")}>
          <h3 className="font-display text-lg font-bold text-white">{title}</h3>
          {picker && <div className="ml-auto w-24 shrink-0 sm:mr-3 sm:w-48">{picker}</div>}
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="text-slate-400 hover:text-white"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function DialogFooter({
  primaryLabel,
  primaryDisabled,
  onPrimary,
  onClose,
  hideCancel,
}: {
  primaryLabel: string;
  primaryDisabled: boolean;
  onPrimary: () => void;
  onClose: () => void;
  hideCancel?: boolean;
}) {
  return (
    <div className="mt-6 flex justify-end gap-2">
      {!hideCancel && (
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
        >
          Cancel
        </button>
      )}
      <button
        type="button"
        onClick={onPrimary}
        disabled={primaryDisabled}
        className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-bold !text-slate-900 transition-colors hover:bg-cyan-400 hover:!text-slate-900 disabled:opacity-50"
      >
        {primaryLabel}
      </button>
    </div>
  );
}
