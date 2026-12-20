import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { workspaceInvitationsQueryOptions, type WorkspaceInvitation } from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";

const labels = {
  ready: "Ready",
  invalid: "Invalid email",
  duplicate: "Duplicate",
  member: "Already a member",
  pending: "Already invited",
  expired: "Expired invitation",
  ambiguous: "Verify account",
  created: "Link changed or unavailable",
};
type Row = { email: string; status: keyof typeof labels; invitation?: WorkspaceInvitation & { token: string } };
type Props = {
  workspaceId: string;
  workspaceName: string;
  invitations: WorkspaceInvitation[];
  now: number;
  onClose: () => void;
};
const primary = "rounded-md bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-50";
const secondary = "rounded-md border border-white/15 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50";

export default function BulkInvitations({ workspaceId, workspaceName, invitations, now, onClose }: Props) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [role, setRole] = useState("viewer");
  const [rows, setRows] = useState<Row[]>([]);
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clipboard, setClipboard] = useState<{ id: string; manual: boolean }>();
  const addresses = text.split(/[,;\s]+/).filter(Boolean);
  const eligible = rows.filter(row => row.status === "ready");
  const created = rows.filter(row => row.status === "created").length;
  const current = new Map(invitations.map(invite => [invite.id, invite.expiresAt]));
  const links = new Map<string, string>();
  const labeled: string[] = [];

  // Only retain new credentials in this view. Drop revoked or regenerated links
  // from the copy actions as soon as the pending list changes.
  for (const { email, invitation } of rows) {
    if (!invitation || current.get(invitation.id) !== invitation.expiresAt || Date.parse(invitation.expiresAt) <= now) continue;
    const url = window.location.origin + "/invite/" + encodeURIComponent(invitation.token);
    links.set(invitation.id, url);
    labeled.push(email + " — " + url);
  }
  const copyText = (id: string) => id === "all" ? labeled.join("\n") : links.get(id);
  const manual = clipboard?.manual ? copyText(clipboard.id) : undefined;

  async function copy(id: string) {
    const value = copyText(id);
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setClipboard({ id, manual: false });
    } catch {
      setClipboard({ id, manual: true });
    }
  }

  async function submit(preview: boolean) {
    if (busy || complete) return;
    setError("");
    setBusy(true);
    try {
      // Never invite a previously skipped recipient if their status changed after review.
      const emails = preview ? addresses : eligible.map(row => row.email);
      const response = await fetchJson<{ rows: Row[] }>("/api/workspaces/" + workspaceId + "/invitations/bulk", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emails, role, preview }),
      });
      if (preview) {
        setRows(response.rows);
        return;
      }
      const result = new Map(response.rows.map(row => [row.email, row]));
      const additions = response.rows.flatMap(({ invitation }) => {
        if (!invitation) return [];
        const { token: _token, ...metadata } = invitation;
        return [metadata];
      });
      const { queryKey } = workspaceInvitationsQueryOptions(workspaceId);
      client.setQueryData(queryKey, (list = []) => [...additions, ...list.filter(item => !additions.some(add => add.id === item.id))]);
      void client.invalidateQueries({ queryKey });
      setRows(rows.map(row => row.status === "ready" ? result.get(row.email)! : row));
      setComplete(true);
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process invitations.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Invite multiple people" className="mt-4 space-y-3 border-t border-white/[0.06] pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-semibold text-white">Invite people to {workspaceName}</h3>
        {!complete && <button type="button" className="text-xs font-semibold text-cyan-200 hover:underline disabled:opacity-50"
          disabled={busy} onClick={onClose}>Invite one person</button>}
      </div>
      {!rows.length ? (
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(true); }}>
          <div>
            <label htmlFor="batch-emails" className="text-sm font-medium text-slate-200">Email addresses</label>
            <p className="mt-1 text-xs leading-5 text-slate-400" id="batch-help">Paste up to 100 addresses, separated by new lines, spaces, commas or semicolons.</p>
            <textarea id="batch-emails" aria-describedby="batch-help" autoCapitalize="off" autoCorrect="off" spellCheck={false}
              value={text} disabled={busy} maxLength={51200} rows={4} onChange={event => setText(event.target.value)}
              placeholder={"alex@example.com\nriley@example.com"}
              className="mt-2 block w-full rounded-lg border border-white/15 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="batch-role" className="text-sm text-slate-300">Role for everyone</label>
            <select id="batch-role" value={role} disabled={busy} onChange={event => setRole(event.target.value)}
              className="rounded-md border border-white/10 bg-[#101218] px-3 py-2 text-sm text-slate-200">
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
              <option value="admin">Admin</option>
            </select>
            <button className={primary + " sm:ml-auto"} type="submit" disabled={busy || !addresses.length || addresses.length > 100}>
              {busy ? "Checking…" : "Review invitations"}
            </button>
          </div>
          {addresses.length > 100 && <p role="alert" className="text-xs text-amber-200">You entered {addresses.length} addresses. Split the list into groups of 100 or fewer.</p>}
          <p className="text-xs leading-5 text-slate-400">You’ll get a private link for each person. No email is sent.</p>
        </form>
      ) : <>
        <div role="status" className="text-sm text-slate-300">
          <strong className="text-cyan-200">{complete ? created + " created" : eligible.length + " ready"}</strong>
          {" · "}{rows.length - (complete ? created : eligible.length)} skipped · <span className="capitalize">{role}</span> · Links expire in 14 days
        </div>
        <ul aria-label="Invitation review" className="max-h-64 divide-y divide-white/10 overflow-y-auto rounded-lg border border-white/10 bg-obsidian/40">
          {rows.map(({ email, status, invitation }, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
              <span className="min-w-0 text-slate-200 [overflow-wrap:anywhere]">{email}</span>
              {invitation && links.has(invitation.id)
                ? <button type="button" onClick={() => void copy(invitation.id)} aria-label={"Copy link for " + email}
                    className="py-1 text-xs font-semibold text-cyan-200 hover:underline">
                    {clipboard?.id === invitation.id && !clipboard.manual ? "Copied" : "Copy link"}
                  </button>
                : <span className={"text-xs " + (status === "ready" ? "text-emerald-300" : status === "invalid" || status === "ambiguous" ? "text-amber-200" : "text-slate-400")}>
                    {labels[status]}
                  </span>}
            </li>
          ))}
        </ul>
        {rows.some(row => row.status === "expired" || row.status === "pending") &&
          <p className="text-xs leading-5 text-slate-400">Existing invitations keep their roles and links. Manage them under Pending invitations below.</p>}
        {complete ? <>
          {links.size > 0 && <p className="text-xs leading-5 text-slate-300">No email sent. Share each link privately with its recipient. Copy all includes email addresses and links.</p>}
          <div className="flex flex-wrap items-center gap-2">
            {!!links.size && <button type="button" className={primary} onClick={() => void copy("all")}>Copy all links</button>}
            <button type="button" className={secondary} onClick={onClose}>Done</button>
          </div>
          {manual ? <label className="block text-xs leading-5 text-slate-300">
            Select the links below and use your device’s Copy command.
            <textarea className="mt-1 w-full rounded-md border border-white/10 bg-obsidian px-3 py-2 font-mono"
              readOnly value={manual} onFocus={event => event.currentTarget.select()} />
          </label> : clipboard && <p role="status" className="text-xs text-emerald-300">
            {clipboard.id === "all" ? "Labeled invitation links copied." : "Invitation link copied."}
          </p>}
        </> : <>
          <p className="text-xs leading-5 text-slate-400">Each ready recipient will receive the <strong className="text-slate-200">{role}</strong> role when they join. Share links privately. No email will be sent.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={primary} disabled={!eligible.length || busy} onClick={() => void submit(false)}>
              {busy ? "Creating…" : "Create " + eligible.length + (eligible.length === 1 ? " invite link" : " invite links")}
            </button>
            <button type="button" disabled={busy} className={secondary} onClick={() => { setRows([]); setError(""); }}>Edit list</button>
          </div>
        </>}
      </>}
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
    </section>
  );
}
