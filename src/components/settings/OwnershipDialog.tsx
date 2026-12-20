import { useEffect, useRef, useState, type FormEvent } from "react";
import { fetchJson } from "@/lib/fetch-json";

export type Reauthentication = "password" | "recent-sso" | "sign-in-with-sso";

export type OwnershipWorkspace = {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  ownerEmail: string;
  admins: { userId: string; email: string }[];
  keyCount: number;
  ssoEnforced: boolean;
};

type Action =
  | { mode: "request"; auth: Reauthentication }
  | { mode: "accept"; auth: Reauthentication; recipientEmail: string; transferId: string }
  | { mode: "recover"; auth: "password" };

const labels = {
  request: ["Transfer ownership", "Request transfer"],
  accept: ["Review transfer", "Accept transfer"],
  recover: ["Recover ownership", "Confirm recovery"],
};

const input = "mt-1.5 min-h-10 w-full rounded-lg border border-white/15 bg-[var(--workspace-input)] px-3 py-2 text-sm text-white";
const button = "min-h-10 rounded-lg px-3.5 py-2 text-sm! font-medium! disabled:cursor-not-allowed disabled:opacity-50";

export default function OwnershipDialog({ workspace, action, onClose }: {
  workspace: OwnershipWorkspace;
  action: Action;
  onClose: (saved: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [title, submitLabel] = labels[action.mode];
  const recovery = action.mode === "recover";
  const authRequired = action.auth === "sign-in-with-sso";

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || authRequired || confirmation !== workspace.slug) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = form.querySelector<HTMLInputElement>('input[name="password"]');
    if (password) password.value = "";
    setSaving(true);
    setError("");
    const base = `/api/workspaces/${workspace.id}/ownership`;
    const url = recovery ? `/api/admin/workspaces/${workspace.id}/recover-owner`
      : action.mode === "accept" ? `${base}/${action.transferId}/accept` : base;
    // Keep the password out of component state and the mutation cache.
    try {
      await fetchJson(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation,
          ...(action.auth === "password" && { password: fields.get("password") }),
          ...(action.mode !== "accept" && { recipientId: fields.get("recipient") }),
          ...(recovery && { ownerId: workspace.ownerId, reason: String(fields.get("reason")).trim() }),
        }),
      });
      onClose(true);
    } catch (err) {
      setSaving(false);
      setError(err instanceof Error ? err.message : "Could not update workspace ownership.");
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="ownership-title"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(false); }}
      className="m-auto w-[calc(100%_-_24px)] max-w-xl rounded-2xl border border-white/15 bg-[var(--workspace-panel)] p-0 text-slate-100 shadow-2xl backdrop:bg-black/75">
      <form onSubmit={submit} className="flex max-h-[92dvh] flex-col">
        <header className="shrink-0 border-b border-white/10 px-5 py-4">
          <h2 id="ownership-title" className="font-display text-xl font-semibold text-white">{title}</h2>
          <p className="mt-1 truncate text-sm text-slate-300">{workspace.name}</p>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-5 text-sm" inert={saving}>
          <div>
            <p className="text-xs font-medium text-slate-400">Current owner</p>
            <p className="mt-1 break-all">{workspace.ownerEmail}</p>
          </div>
          {action.mode === "accept" ? (
            <div>
              <p className="text-xs font-medium text-cyan-300">New owner</p>
              <p className="mt-1 break-all">{action.recipientEmail} (you)</p>
            </div>
          ) : (
            <label className="block">
              New owner
              <select name="recipient" required defaultValue="" aria-label="New owner" className={input}>
                <option value="" disabled>Choose a workspace admin</option>
                {workspace.admins.map(admin => <option key={admin.userId} value={admin.userId}>{admin.email}</option>)}
              </select>
            </label>
          )}
          <div className="space-y-1.5 rounded-lg border border-amber-300/20 bg-amber-300/5 px-3.5 py-3 text-xs leading-5 text-amber-100">
            <p className="font-semibold">{action.mode === "request"
              ? "The admin has 24 hours to accept in Settings → Team."
              : recovery ? "Recovery takes effect immediately without acceptance." : "Accepting changes ownership immediately."}</p>
            <p>The previous owner becomes an admin. The transfer resets custom permissions and revokes workspace API keys for both accounts.</p>
            {workspace.keyCount > 0 && <p>Review integrations before continuing. This workspace has {workspace.keyCount} API {workspace.keyCount === 1 ? "key" : "keys"} in total.</p>}
            {workspace.ssoEnforced && <p>SSO is required. Check that both accounts can sign in under their new roles.</p>}
          </div>
          {recovery && (
            <label className="block">
              Recovery reason
              <textarea name="reason" required minLength={10} maxLength={500} rows={2} aria-label="Recovery reason"
                aria-describedby="reason-hint" className={input} />
              <span id="reason-hint" className="mt-1 block text-xs leading-5 text-slate-400">Enter 10–500 characters for the audit log. Leave out passwords and secrets.</span>
            </label>
          )}
          {authRequired ? (
            <p role="alert" className="text-sm leading-6 text-cyan-200">
              Sign out and sign in with this workspace’s SSO. Return to Settings → Team within five minutes to confirm the transfer.
            </p>
          ) : (
            <>
              <label className="block">
                Confirm workspace slug
                <span id="slug-hint" className="mt-1 block text-xs leading-5 text-slate-400">
                  Type <code className="select-all break-all text-cyan-200">{workspace.slug}</code> to confirm.
                </span>
                <input aria-label="Confirm workspace slug" aria-describedby="slug-hint" required autoCapitalize="none"
                  spellCheck={false} autoComplete="off" value={confirmation} onChange={e => setConfirmation(e.target.value)} className={input} />
              </label>
              {action.auth === "password" ? (
                <label className="block">
                  Current password
                  <input name="password" type="password" autoComplete="current-password" required className={input} />
                </label>
              ) : <p className="text-xs text-slate-300">Verified by your recent SSO sign-in.</p>}
            </>
          )}
        </div>
        <footer className="shrink-0 border-t border-white/10 px-5 py-4">
          {error && <p role="alert" className="mb-3 break-words text-sm text-rose-300">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={button + " text-slate-200 hover:bg-white/10"} disabled={saving} onClick={() => onClose(false)}>Cancel</button>
            {!authRequired && (
              <button type="submit" disabled={saving || confirmation !== workspace.slug}
                className={button + (recovery ? " bg-amber-300 text-slate-950 hover:bg-amber-200" : " bg-cyan-300 text-slate-950 hover:bg-cyan-200")}>
                {saving ? "Saving…" : submitLabel}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
