import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { workspaceMembersQueryOptions, type WorkspaceMember } from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import {
  PERMISSION_CATALOG,
  workspacePermissions,
  type CustomPermission,
  type PermissionOverrides,
  type WorkspacePermission,
  type WorkspaceRole,
} from "@/lib/permissions";

const groups = [...new Set(PERMISSION_CATALOG.map(item => item.group))].map(group => ({
  group,
  items: PERMISSION_CATALOG.filter(item => item.group === group),
}));

const selectStyle = "min-h-10 rounded-lg border bg-[var(--workspace-input)] px-3 py-2 text-sm disabled:opacity-60";
const buttonStyle = "min-h-10 rounded-lg px-3 py-2 text-sm! font-medium! disabled:cursor-not-allowed disabled:opacity-45";

function blockedBy(item: (typeof PERMISSION_CATALOG)[number], permissions: readonly WorkspacePermission[]) {
  if (!("requires" in item) || !permissions.includes(item.key) || permissions.includes(item.requires)) return null;
  return PERMISSION_CATALOG.find(entry => entry.key === item.requires)?.label;
}

export function MyCustomPermissions({ member }: { member: WorkspaceMember }) {
  const custom = PERMISSION_CATALOG.filter(item => member.permissionOverrides?.[item.key] !== undefined);
  return (
    <details className="mt-2 text-xs leading-5">
      <summary className="cursor-pointer text-cyan-300">My custom permissions ({custom.length})</summary>
      <ul className="mt-1 text-slate-300">
        {custom.map(item => {
          const required = blockedBy(item, member.permissions ?? []);
          return <li key={item.key}>{item.label} · {required
            ? <span className="text-amber-200">Blocked until {required} is allowed</span>
            : member.permissions?.includes(item.key) ? "Allowed" : "Denied"}</li>;
        })}
      </ul>
    </details>
  );
}

export default function MemberPermissionsDialog({ member, workspaceId, onClose }: {
  member: WorkspaceMember;
  workspaceId: string;
  onClose: (saved: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const [role, setRole] = useState(member.role);
  const [overrides, setOverrides] = useState<PermissionOverrides>(member.permissionOverrides ?? {});
  const changedRole = role !== member.role;
  const changed = changedRole || PERMISSION_CATALOG.some(({ key }) => overrides[key] !== member.permissionOverrides?.[key]);
  const customCount = Object.keys(overrides).length;
  const defaults = workspacePermissions(role);
  const effective = workspacePermissions(role, overrides);
  const allowed = PERMISSION_CATALOG.filter(({ key }) => effective.includes(key)).length;

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const save = useMutation({
    mutationFn: () => fetchJson(`/api/workspaces/${workspaceId}/members/${member.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: changedRole ? role : undefined, permissionOverrides: overrides }),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: workspaceMembersQueryOptions(workspaceId).queryKey });
      onClose(true);
    },
  });

  function setPermission(key: CustomPermission, value: string) {
    const next = { ...overrides };
    if (value === "default") delete next[key];
    else next[key] = value === "allow";
    setOverrides(next);
  }

  return (
    <dialog ref={dialog} aria-labelledby="member-permissions-title"
      onCancel={event => { event.preventDefault(); if (!save.isPending) onClose(false); }}
      className="m-auto w-[calc(100%_-_24px)] max-w-2xl rounded-2xl border border-white/15 bg-[var(--workspace-panel)] p-0 text-slate-100 shadow-2xl backdrop:bg-black/75">
      <div className="flex max-h-[92dvh] flex-col">
        <header className="shrink-0 border-b border-white/10 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 id="member-permissions-title" className="font-display text-xl font-semibold text-white">Member permissions</h2>
              <p className="mt-1 break-all text-sm text-slate-300">{member.email}</p>
            </div>
            <label className="flex items-center gap-3 text-sm text-slate-300">
              Base role
              <select value={role} disabled={save.isPending} className={selectStyle + " border-white/15 text-white"}
                onChange={event => {
                  const next = event.target.value as WorkspaceRole;
                  setRole(next);
                  setOverrides(next === member.role ? member.permissionOverrides ?? {} : {});
                }}>
                <option value="viewer">Viewer</option>
                <option value="editor">Editor</option>
                <option value="admin">Admin</option>
              </select>
            </label>
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-400">
            All members have read access. Changing the base role resets custom permissions.
          </p>
        </header>
        <div className="min-h-24 overflow-y-auto overscroll-contain bg-black/10 px-4 pb-2 sm:px-6">
          {groups.map(({ group, items }) => (
            <section key={group}>
              <h3 className="pt-5 pb-1 text-xs font-semibold uppercase tracking-wider text-cyan-300">{group}</h3>
              <div className="divide-y divide-white/[0.07]">
                {items.map(item => {
                  const { key, label, description } = item;
                  const required = blockedBy(item, effective);
                  const override = overrides[key];
                  const tone = override === undefined ? "border-white/15 text-slate-300"
                    : override ? "border-emerald-400/40 text-emerald-300" : "border-rose-400/40 text-rose-300";
                  return (
                    <div key={key} className="grid items-center gap-2 py-3 sm:grid-cols-[1fr_11rem] sm:gap-6">
                      <div>
                        <label htmlFor={key} className="text-sm font-medium text-white">{label}</label>
                        <p id={key + "-hint"} className="mt-0.5 text-xs leading-5 text-slate-400">
                          {description}
                          {required && <span role="status" className="block font-medium text-amber-200">Blocked until {required} is allowed.</span>}
                        </p>
                      </div>
                      <select id={key} aria-describedby={key + "-hint"} disabled={save.isPending}
                        value={override === undefined ? "default" : override ? "allow" : "deny"}
                        onChange={event => setPermission(key, event.target.value)} className={selectStyle + " " + tone}>
                        <option value="default">Default · {defaults.includes(key) ? "Allowed" : "Denied"}</option>
                        <option value="allow">Allow</option>
                        <option value="deny">Deny</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
        <footer className="shrink-0 border-t border-white/10 px-4 pb-4 pt-2 sm:px-6 sm:pb-5">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <p role="status" className="text-xs text-slate-300">{allowed} of {PERMISSION_CATALOG.length} permissions granted · {customCount} custom</p>
            <button type="button" disabled={save.isPending || !customCount} onClick={() => setOverrides({})}
              className="min-h-10 text-xs! font-medium! text-cyan-300 hover:underline disabled:text-slate-500 disabled:no-underline">
              Reset to role defaults
            </button>
          </div>
          {save.error && <p role="alert" className="mb-3 text-sm text-rose-300">{save.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={save.isPending} onClick={() => onClose(false)}
              className={buttonStyle + " border border-white/15 hover:bg-white/5"}>Cancel</button>
            <button type="button" disabled={save.isPending || !changed} onClick={() => save.mutate()}
              className={buttonStyle + " bg-cyan-300 text-slate-950 hover:bg-cyan-200"}>
              {save.isPending ? "Saving…" : "Save permissions"}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
