import { useDraftProject, ProjectSelect } from "@/components/Projects";
import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiQueryKeys } from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import type { FlowStep } from "@/lib/runner/types";
import Icon from "./navbar/Icon";
import { LaunchModal } from "./run-launch/LaunchModal";
import { launchInput, launchLabel } from "./run-launch/LaunchSetup";

type Props = {
  workspaceId?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
};

export default function HostedBrowserTest({ workspaceId, onClose, onSaved }: Props) {
  const queryClient = useQueryClient();
  const [creationProject, setCreationProject] = useDraftProject();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [expected, setExpected] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!workspaceId) return setError("Select a workspace before saving.");
    if (!name.trim() || !expected.trim()) return setError("Enter a test name and the text you expect to find.");
    const url = address.trim();
    const target = URL.canParse(url) ? new URL(url) : null;
    if (!target || !["http:", "https:"].includes(target.protocol) || target.username || target.password) {
      return setError("Enter an HTTP or HTTPS address without a username or password.");
    }
    setSaving(true);
    setError("");
    try {
      const common = { url, source: "web", timestamp: Date.now() };
      const steps: FlowStep[] = [
        { ...common, id: crypto.randomUUID(), action: "navigate", selector: "", tag_name: "", value: url },
        { ...common, id: crypto.randomUUID(), action: "assert", selector: "body", tag_name: "body",
          assertion_type: "text_contains", value: expected.trim() },
      ];
      const flow = await fetchJson<{ id: string }>("/api/flows", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace": workspaceId },
        body: JSON.stringify({ projectId: creationProject, name: name.trim(), source: "web", steps }),
      });
      void queryClient.invalidateQueries({ queryKey: apiQueryKeys.flows.all });
      onSaved(flow.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this test.");
      setSaving(false);
    }
  }

  return (
    <LaunchModal labelledBy="browser-test-title" onClose={() => { if (!saving) onClose(); }}>
      <form onSubmit={submit} aria-busy={saving}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold" id="browser-test-title">New browser test</h2>
            <p className="mt-1 text-sm text-slate-400">Open a page in Chromium and check that it contains the expected text.</p>
          </div>
          <button type="button" className="rh-control" onClick={onClose} disabled={saving} aria-label="Close"><Icon name="close" /></button>
        </div>
        <fieldset disabled={saving} className="mt-6 min-w-0">
          <label className="mb-4 flex items-center justify-between gap-3 text-sm font-semibold">
            Project
            <ProjectSelect value={creationProject} onChange={setCreationProject} />
          </label>
          <label className={launchLabel} htmlFor="browser-test-name">Test name</label>
          <input autoFocus required className={launchInput} id="browser-test-name" value={name}
            onChange={event => setName(event.target.value)} placeholder="Homepage welcome message" />
          <div className="mt-5 grid min-w-0 gap-5 rounded-xl border border-white/10 p-4">
            <div className="flex min-w-0 gap-3">
              <span aria-hidden="true" className="font-mono text-xs text-cyan-300">01</span>
              <div className="min-w-0 flex-1">
                <label className={launchLabel} htmlFor="browser-test-url">Target URL</label>
                <input type="url" required className={launchInput} id="browser-test-url" value={address}
                  onChange={event => setAddress(event.target.value)} placeholder="https://example.com/" spellCheck={false} />
              </div>
            </div>
            <div className="flex min-w-0 gap-3">
              <span aria-hidden="true" className="font-mono text-xs text-cyan-300">02</span>
              <div className="min-w-0 flex-1">
                <label className={launchLabel} htmlFor="browser-test-text">Expected text</label>
                <input required className={launchInput} id="browser-test-text" value={expected}
                  onChange={event => setExpected(event.target.value)} placeholder="Welcome back" aria-describedby="browser-text-hint" />
                <p id="browser-text-hint" className="mt-2 text-xs text-slate-400">Use the same capitalization as the page.</p>
              </div>
            </div>
          </div>
        </fieldset>
        {error && <p role="alert" className="mt-4 text-sm text-rose-300">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" disabled={saving} className="rh-control" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={saving} className="rounded-lg bg-[var(--workspace-accent)] px-5 py-2 text-sm font-semibold text-[var(--workspace-accent-ink)] hover:brightness-110 disabled:opacity-60">
            {saving ? "Saving…" : "Save test"}
          </button>
        </div>
      </form>
    </LaunchModal>
  );
}
