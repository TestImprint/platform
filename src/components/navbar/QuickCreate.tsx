import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { fetchJson } from "@/lib/fetch-json";

export default function QuickCreate({
  kind,
  workspaceId,
  onClose,
}: {
  kind: "test-cases" | "suites";
  workspaceId: string;
  onClose: () => void;
}) {
  const client = useQueryClient(),
    navigate = useNavigate();
  const [text, setText] = useState(""),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const suite = kind === "suites",
    subject = suite ? "suite" : "test case";
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function create() {
    const value = text.trim();
    if (!value || saving) return;
    setSaving(true);
    setError("");
    try {
      const { id } = await fetchJson<{ id: string }>("/api/" + kind, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workspace": workspaceId,
        },
        body: JSON.stringify(
          suite ? { name: value } : { title: value, workspaceId },
        ),
      });
      void client.invalidateQueries({ queryKey: [kind] });
      void client.invalidateQueries({
        queryKey: ["case-library", workspaceId],
      });
      onClose();
      void navigate({
        to: suite ? "/dashboard/suites/$id" : "/dashboard/test-cases/$id",
        params: { id },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create " + subject);
      setSaving(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="quick-create-heading"
      className="ti-create"
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <h2
          className="font-display text-xl font-semibold"
          id="quick-create-heading"
        >
          New {subject}
        </h2>
        <label className="my-5 grid gap-2 text-sm">
          {suite ? "Suite name" : "Test case title"}
          <input
            autoFocus
            required
            className="rounded-lg border border-[var(--workspace-border)] bg-[var(--workspace-input)] p-2.5"
            value={text}
            disabled={saving}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="mb-3 text-sm text-rose-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-3">
          <button
            type="button"
            className="ti-control"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="ti-control ti-primary"
            disabled={!text.trim() || saving}
          >
            {saving ? "Creating…" : "Create " + subject}
          </button>
        </div>
      </form>
    </dialog>
  );
}
