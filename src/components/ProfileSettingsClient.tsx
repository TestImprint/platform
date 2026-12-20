import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { fadeUp } from "@/lib/motion";
import { authQueryOptions, type AuthUser } from "@/lib/auth";
import {
  apiKeysQueryOptions,
  workspacesQueryOptions,
  workspaceMembersQueryOptions,
  workspaceInvitationsQueryOptions,
  suitesQueryOptions,
  type ApiKeyRecord,
  type WorkspaceMember,
  type WorkspaceInvitation,
} from "@/lib/api";
import { fetchJson } from "@/lib/fetch-json";
import { can } from "@/lib/permissions";
import WorkspacePage from "./WorkspacePage";
import "./settings/settings.css";
import AddonsSection from "./settings/AddonsSection";
import AISettingsSection from "./settings/AISettingsSection";
import MemberPermissionsDialog, { MyCustomPermissions } from "./settings/MemberPermissionsDialog";
import WorkspaceOwnership from "./settings/WorkspaceOwnership";
import BulkInvitations from "./BulkInvitations";
import { GoogleAccount } from "./GoogleSignIn";
import { BetaAdministration, HostedAiSettings } from "./settings/HostedPilot";
import SsoSection from "./settings/SsoSection";
import { IntegrationsSection } from "./settings/IntegrationsSection";
import { EnvironmentsSection } from "./settings/EnvironmentsSection";
import ReporterIntegrationPanel from "./automation/ReporterIntegrationPanel";

const SystemUpdates = lazy(() => import("./settings/SystemUpdates"));

const sections = [
  { id: "profile", label: "Profile" },
  { id: "team", label: "Team" },
  { id: "sso", label: "Single sign-on" },
  { id: "environments", label: "Environments" },
  { id: "api-keys", label: "API Keys" },
  { id: "reporters", label: "Reporters" },
  { id: "integrations", label: "Integrations" },
  { id: "ai", label: "AI providers" },
  { id: "addons", label: "Add-ons" },
  { id: "dashboard", label: "Public dashboard" },
  { id: "beta", label: "Beta administration" },
  { id: "updates", label: "System updates" },
] as const;
type Section = (typeof sections)[number]["id"];

const sectionIcons: Record<Section, string> = {
  beta: "M12 3l8 3v5c0 5-3 8-8 10-5-2-8-5-8-10V6zM8 12l3 3 5-6",
  profile: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0",
  team: "M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20a7 6 0 0 1 14 0M16 4a4 4 0 0 1 0 8m2 3q4 1 4 5",
  sso: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM9 12l2 2 4-5",
  environments: "M3 5h18v6H3zM3 14h18v6H3zM6 8h.2M6 17h.2",
  "api-keys": "M10 14a6 6 0 1 1 5-5L4 20H2v-5l2-2h3v-3l1-1M17 6h.1",
  reporters: "M3 3v18h18M8 16v-5m5 5V5m5 11V8",
  integrations: "M7 8V3m10 5V3M5 8h14v3a7 7 0 0 1-14 0ZM12 18v4",
  ai: "M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6",
  addons: "M3 3h7v7H3zM14 14h7v7h-7zM3 14h7v7H3zM14 6h7m-3.5-3.5v7",
  dashboard: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3q-8 9 0 18 8-9 0-18",
  updates: "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5M12 7v10m-4-4 4 4 4-4",
};

function formatDate(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString();
}

export default function ProfileSettingsClient() {
  const queryClient = useQueryClient();
  const { data: user } = useQuery(authQueryOptions);
  const isWorkspaceOwner = user?.activeWorkspace?.role === "owner";
  const { data: apiKeys = [] } = useQuery({
    ...apiKeysQueryOptions(),
    enabled: isWorkspaceOwner,
  });

  const { tab } = useSearch({ from: "/dashboard/settings" });
  const availableSections = user?.hosted
    ? sections.filter(item => ["profile", "team", "sso", "environments", "api-keys", "reporters", "ai"].includes(item.id)
      || (item.id === "beta" && user.platformAdmin))
    : sections.filter(item => item.id !== "beta");
  const section = availableSections.find((item) => item.id === tab)?.id ?? "profile";
  const navigate = useNavigate();
  const setSection = (next: Section) => {
    navigate({
      to: "/dashboard/settings",
      search: next === "profile" ? {} : { tab: next },
      replace: true,
    });
  };

  return (
    <WorkspacePage title="Settings" className="settings-page"
      guide={section === "updates" ? "update-center" : "workspaces"}
      guideLabel={section === "updates" ? "Appliance guide" : "Workspace guide"}>
      <div className="settings-layout">
        <nav aria-label="Settings sections" className="settings-sections">
          {availableSections.map((item) => (
            <button key={item.id} type="button" aria-pressed={section === item.id}
              data-section={item.id} onClick={() => setSection(item.id)}>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none"
                stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d={sectionIcons[item.id]} />
              </svg>
              {user?.hosted && item.id === "ai" ? "AI test drafts" : item.label}
            </button>
          ))}
        </nav>
        <div className="settings-content" data-section={section}>
      {section === "updates" && user && (
        can(user.activeWorkspace, "operations:manage") && user.activeWorkspace ? (
          <Suspense fallback={<p role="status">Loading system updates…</p>}>
            <SystemUpdates key={user.id + ":" + user.activeWorkspace.id}
              workspaceId={user.activeWorkspace.id} userId={user.id} />
          </Suspense>
        ) : (
          <section className="work-panel">
            <h2 className="work-heading">System updates</h2>
            <p className="mt-2">Contact your workspace owner to request an appliance update. Viewing update status requires the Manage operations permission.</p>
          </section>
        )
      )}
      {section === "profile" && user && (
        <ProfileSection user={user} queryClient={queryClient} />
      )}
      {section === "profile" && user?.hosted && <GoogleAccount />}
      {section === "beta" && user?.platformAdmin && user.activeWorkspace && (
        <BetaAdministration userId={user.id} workspaceId={user.activeWorkspace.id} />
      )}
      {section === "ai" && user?.hosted && user.activeWorkspace && (
        <HostedAiSettings key={user.activeWorkspace.id} workspaceId={user.activeWorkspace.id} owner={isWorkspaceOwner} />
      )}
      {section === "ai" && user?.activeWorkspace && !user.hosted && (
        <AISettingsSection key={user.id + ":" + user.activeWorkspace.id} workspace={user.activeWorkspace} />
      )}
      {section === "team" && user && (
        <TeamSection key={`${user.id}:${user.activeWorkspace?.id}:${user.activeWorkspace?.role}`} user={user} queryClient={queryClient} />
      )}
      {section === "sso" && user?.activeWorkspace && (
        <SsoSection hosted={user.hosted} key={user.activeWorkspace.id} workspace={user.activeWorkspace} email={user.email} />
      )}
      {section === "environments" && user && (
        <EnvironmentsSection user={user} queryClient={queryClient} />
      )}
      {section === "api-keys" && isWorkspaceOwner && (
        <ApiKeysSection keys={apiKeys} queryClient={queryClient} />
      )}
      {section === "api-keys" && user && !isWorkspaceOwner && (
        <motion.section
          variants={fadeUp}
          className="rounded-xl border border-white/10 bg-white/[0.03] p-6"
        >
          <h2 className="font-display text-base font-bold text-white">Owner access required</h2>
          <p className="mt-2 text-sm text-slate-400">
            Only workspace owners can create or revoke API keys.
          </p>
        </motion.section>
      )}
      {section === "reporters" && <ReportersSection />}
      {section === "integrations" && <IntegrationsSection queryClient={queryClient} />}
      {section === "addons" && user?.activeWorkspace && (
        <AddonsSection key={user.activeWorkspace.id} workspace={user.activeWorkspace} />
      )}
      {section === "dashboard" && user && (
        can(user.activeWorkspace, "integrations:manage") ? (
          <PublicDashboardSection queryClient={queryClient} />
        ) : (
          <p className="text-sm text-slate-400">Configuring the public dashboard requires the Manage integrations permission. Ask your workspace owner for access.</p>
        )
      )}
        </div>
      </div>
    </WorkspacePage>
  );
}

/* ── Team Section ────────────────────────────────────────────────────────── */

type InvitationWithToken = WorkspaceInvitation & { token: string };
type InvitationAction =
  | { action: "create"; email: string; role: string }
  | { action: "view" | "regenerate" | "revoke"; id: string };

function useInvitationAction(workspaceId: string, onCreated: () => void) {
  const client = useQueryClient();
  const { queryKey } = workspaceInvitationsQueryOptions(workspaceId);
  const base = `/api/workspaces/${workspaceId}/invitations`;

  // One operation at a time. A new request or Hide link clears the previous URL.
  return useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (request: InvitationAction) => {
      if (request.action === "create") {
        return fetchJson<InvitationWithToken>(base, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: request.email, role: request.role }),
        });
      }
      const path = `${base}/${request.id}`;
      if (request.action === "revoke") {
        await fetchJson(path, { method: "DELETE" });
        return null;
      }
      if (request.action === "view") {
        return fetchJson<InvitationWithToken>(path + "/link", { cache: "no-store" });
      }
      return fetchJson<InvitationWithToken>(path + "/regenerate", { method: "POST" });
    },
    onSuccess: (data, request) => {
      if (request.action === "create") onCreated();
      // The list can be reused between visits. Keep the private link out of it.
      client.setQueryData(queryKey, (current = []) => {
        if (request.action === "revoke") return current.filter(item => item.id !== request.id);
        if (!data) return current;
        const { token: _token, ...metadata } = data;
        if (!current.some(item => item.id === data.id)) return [metadata, ...current];
        return current.map(item => item.id === data.id ? metadata : item);
      });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey });
    },
  });
}

function TeamSection({
  user,
  queryClient,
}: {
  user: NonNullable<AuthUser>;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const { data: workspaces = [] } = useQuery(workspacesQueryOptions());
  const activeWorkspaceId = user.activeWorkspace?.id ?? null;
  const isOwner = user.activeWorkspace?.role === "owner";

  const { data: members = [], error: membersError, isLoading: membersLoading } = useQuery({
    ...workspaceMembersQueryOptions(activeWorkspaceId ?? ""),
    enabled: !!activeWorkspaceId,
    refetchOnWindowFocus: "always",
  });
  const { data: invitations = [], error: invitationsError } = useQuery({
    ...workspaceInvitationsQueryOptions(activeWorkspaceId ?? ""),
    enabled: !!activeWorkspaceId && isOwner,
    refetchOnWindowFocus: "always",
  });

  const [showCreate, setShowCreate] = useState(false);
  const [newWsName, setNewWsName] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteMultiple, setInviteMultiple] = useState(false);
  const [inviteRole, setInviteRole] = useState<"admin" | "editor" | "viewer">("editor");
  const invitationAction = useInvitationAction(activeWorkspaceId ?? "", () => setInviteEmail(""));
  const creating = invitationAction.variables?.action === "create";
  const [now, setNow] = useState(Date.now);
  const nextExpiry = invitations.reduce((next, invitation) => {
    const time = Date.parse(invitation.expiresAt);
    return time > now ? Math.min(next, time) : next;
  }, Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);
  const shown = invitationAction.data;
  const visibleLink = shown && invitations.some(invitation =>
    invitation.id === shown.id && invitation.expiresAt === shown.expiresAt && Date.parse(invitation.expiresAt) > now
  ) ? shown : null;

  const createWorkspace = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newWsName.trim() }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to create workspace");
      return res.json();
    },
    onSuccess: () => {
      setNewWsName("");
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });

  const renameWorkspace = useMutation({
    mutationFn: async () => {
      if (!activeWorkspaceId) return;
      const res = await fetch(`/api/workspaces/${activeWorkspaceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: renameValue.trim() }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Failed to rename");
      return res.json();
    },
    onSuccess: () => {
      setRenameOpen(false);
      queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
    },
  });

  const removeMember = useMutation({
    mutationFn: async (memberId: string) => {
      if (!activeWorkspaceId) return;
      const res = await fetch(
        `/api/workspaces/${activeWorkspaceId}/members/${memberId}`,
        { method: "DELETE" },
      );
      if (!res.ok && res.status !== 204) {
        throw new Error((await res.json()).error ?? "Failed to remove member");
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["workspaces", activeWorkspaceId, "members"] });
      queryClient.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });

  return (
    <motion.div variants={fadeUp} className="space-y-6">
      {/* Active workspace card */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6">
        <div className="flex items-start justify-between mb-4 gap-4">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-cyan-400">Current workspace</p>
            <h2 className="text-2xl font-bold text-white mt-1 truncate">
              {user.activeWorkspace?.name ?? user.workspace}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              You are{" "}
              <span className="text-slate-300">
                {user.activeWorkspace?.role === "owner" ? "the owner" : "a member"}
              </span>
              {" · "}
              {members.length} {members.length === 1 ? "member" : "members"}
            </p>
          </div>
          {isOwner && (
            <button
              type="button"
              onClick={() => {
                setRenameValue(user.activeWorkspace?.name ?? "");
                setRenameOpen(true);
              }}
              className="rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10"
            >
              Rename
            </button>
          )}
        </div>

        {renameOpen && (
          <div className="flex items-center gap-2 mb-4 p-3 rounded-md border border-white/10 bg-obsidian/40">
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              maxLength={120}
              className="flex-1 rounded-md bg-white/5 border border-white/10 px-3 py-1.5 text-sm text-white"
              placeholder="Workspace name"
            />
            <button
              type="button"
              onClick={() => renameWorkspace.mutate()}
              disabled={!renameValue.trim() || renameWorkspace.isPending}
              className="rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setRenameOpen(false)}
              className="rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Invite form */}
        {isOwner && activeWorkspaceId && inviteMultiple ? (
          <BulkInvitations
            workspaceId={activeWorkspaceId}
            workspaceName={user.activeWorkspace?.name ?? user.workspace}
            invitations={invitations}
            now={now}
            onClose={() => setInviteMultiple(false)}
          />
        ) : isOwner ? (
          <div className="mt-4 border-t border-white/[0.06] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 break-words text-sm font-semibold text-white">Invite someone to {user.activeWorkspace?.name}</p>
              <button type="button" disabled={invitationAction.isPending}
                onClick={() => { invitationAction.reset(); setInviteMultiple(true); }}
                className="rounded-md border border-cyan-400/30 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-400/10 disabled:opacity-50">
                Invite multiple
              </button>
            </div>
            <p className="mt-1 mb-3 text-xs leading-relaxed text-slate-400">
              Create a link and share it privately. It selects this workspace and role when your teammate joins.
            </p>
            <form
              className="flex flex-col flex-wrap gap-2 sm:flex-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (invitationAction.isPending || !inviteEmail.trim()) return;
                invitationAction.mutate({ action: "create", email: inviteEmail.trim(), role: inviteRole });
              }}
            >
              <input
                type="email"
                aria-label="Invite email"
                placeholder="teammate@company.com"
                required
                disabled={creating && invitationAction.isPending}
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="min-w-0 flex-1 rounded-md bg-white/5 border border-white/10 px-3 py-2 text-sm text-white placeholder-slate-500 sm:basis-48"
              />
              <select
                value={inviteRole}
                disabled={creating && invitationAction.isPending}
                onChange={(event) => setInviteRole(event.target.value as "admin" | "editor" | "viewer")}
                aria-label="Invitation role"
                className="rounded-md border border-white/10 bg-[#101218] px-3 py-2 text-sm text-slate-300"
              >
                <option value="viewer">Viewer</option>
                <option value="editor">Editor</option>
                <option value="admin">Admin</option>
              </select>
              <button
                type="submit"
                disabled={!inviteEmail.trim() || invitationAction.isPending}
                className="rounded-md bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
              >
                {creating && invitationAction.isPending ? "Creating…" : "Create invite link"}
              </button>
            </form>
            {creating && invitationAction.error && <p role="alert" className="mt-2 text-xs text-rose-300">{invitationAction.error.message}</p>}
            {creating && visibleLink && <InvitationLink key={visibleLink.id + visibleLink.expiresAt} invitation={visibleLink} />}
          </div>
        ) : (
          <p className="text-xs text-slate-500 mt-4 border-t border-white/[0.06] pt-4">
            Only workspace owners can invite members, change permissions or remove members.
          </p>
        )}
      </div>

      {/* Members list */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02]">
        <div className="px-4 py-4 border-b border-white/[0.06] sm:px-6">
          <h3 className="text-sm font-semibold text-white">Members ({members.length})</h3>
          {isOwner && <p className="mt-1 text-xs leading-5 text-slate-400">Use Permissions to change a teammate’s role or adjust individual actions.</p>}
        </div>
        {membersLoading && <p role="status" className="p-4 text-sm text-slate-400">Loading members…</p>}
        {membersError && <p role="alert" className="p-4 text-sm text-rose-300">{membersError.message}</p>}
        {removeMember.error && <p role="alert" className="p-4 text-sm text-rose-300">{removeMember.error.message}</p>}
        <div className="divide-y divide-white/[0.06]">
          {members.map((m) => (
            <MemberRow
              key={m.id}
              member={m}
              isMe={m.userId === user.id}
              editableWorkspaceId={isOwner && m.role !== "owner" && m.userId !== user.id ? activeWorkspaceId : null}
              onRemove={() => removeMember.mutate(m.id)}
            />
          ))}
        </div>
      </div>

      {/* Pending invitations */}
      {isOwner && invitationsError && <p role="alert" className="text-sm text-rose-300">{invitationsError.message}</p>}
      {isOwner && invitations.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-white/[0.02]">
          <div className="px-4 py-4 border-b border-white/[0.06] sm:px-6">
            <h3 className="text-sm font-semibold text-white">Pending invitations ({invitations.length})</h3>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {invitations.map((inv) => (
              <InvitationRow
                key={inv.id}
                invitation={inv}
                action={invitationAction}
                expired={Date.parse(inv.expiresAt) <= now}
                link={!creating && visibleLink?.id === inv.id ? visibleLink : null}
              />
            ))}
          </div>
        </div>
      )}

      {user.activeWorkspace && (isOwner || user.activeWorkspace.role === "admin") && (
        <WorkspaceOwnership workspace={user.activeWorkspace} userId={user.id} members={members} />
      )}

      {/* All workspaces / create */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Your workspaces</h3>
            <p className="text-xs text-slate-500 mt-1">
              Switch between workspaces or create a new one.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="rounded-md bg-cyan-500/10 border border-cyan-500/30 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
          >
            {showCreate ? "Cancel" : "+ New workspace"}
          </button>
        </div>

        {showCreate && (
          <div className="flex gap-2 mb-3 p-3 rounded-md border border-white/10 bg-obsidian/40">
            <input
              type="text"
              placeholder="Workspace name"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              maxLength={120}
              className="flex-1 rounded-md bg-white/5 border border-white/10 px-3 py-1.5 text-sm text-white"
            />
            <button
              type="button"
              onClick={() => createWorkspace.mutate()}
              disabled={!newWsName.trim() || createWorkspace.isPending}
              className="rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              Create
            </button>
          </div>
        )}

        <div className="space-y-1.5">
          {workspaces.map((w) => (
            <div
              key={w.id}
              className={`flex items-center gap-3 p-3 rounded-lg border ${
                w.id === activeWorkspaceId
                  ? "border-cyan-500/30 bg-cyan-500/5"
                  : "border-white/[0.06] bg-white/[0.02]"
              }`}
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-cyan-500/30 to-blue-500/30 text-xs font-bold text-cyan-300 ring-1 ring-white/10">
                {w.name.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-white truncate">{w.name}</p>
                <p className="text-[11px] text-slate-500">
                  {w.role === "owner" ? "Owner" : "Member"} · {w.memberCount}{" "}
                  {w.memberCount === 1 ? "member" : "members"}
                </p>
              </div>
              {w.id === activeWorkspaceId ? (
                <span className="text-[10px] font-semibold uppercase tracking-wider text-cyan-400">Active</span>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await fetch("/api/workspaces/switch", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ workspaceId: w.id }),
                    });
                    if (res.ok) {
                      await queryClient.invalidateQueries();
                      window.location.reload();
                    }
                  }}
                  className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-300 hover:bg-white/10"
                >
                  Switch
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </motion.div>
  );
}

function MemberRow({
  member,
  isMe,
  editableWorkspaceId,
  onRemove,
}: {
  member: WorkspaceMember;
  isMe: boolean;
  editableWorkspaceId: string | null;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const customCount = Object.keys(member.permissionOverrides ?? {}).length;
  const initial = (member.name || member.email).charAt(0).toUpperCase();
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full overflow-hidden bg-gradient-to-br from-cyan-500/30 to-blue-500/30 text-xs font-bold text-cyan-300 ring-1 ring-white/10">
        {member.image ? (
          <img src={member.image} alt="" className="h-full w-full object-cover" />
        ) : (
          initial
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-white truncate">
          {member.name || member.email.split("@")[0]}
          {isMe && <span className="ml-2 text-[10px] text-cyan-400">(you)</span>}
        </p>
        <p className="truncate text-xs text-slate-400">{member.email}</p>
        {customCount > 0 && (isMe ? <MyCustomPermissions member={member} /> : (
          <p className="mt-1 text-xs text-cyan-300">{customCount} custom {customCount === 1 ? "permission" : "permissions"}</p>
        ))}
        {saved && <p role="status" className="mt-1 text-xs text-emerald-300">Permissions saved.</p>}
      </div>
      <span
        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
          member.role === "owner"
            ? "bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30"
            : "bg-white/[0.06] text-slate-400"
        }`}
      >
        {member.role}
      </span>
      {editableWorkspaceId && (
        <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto">
          <button type="button" aria-haspopup="dialog" aria-label={`Permissions for ${member.email}`}
            onClick={() => { setSaved(false); setEditing(true); }}
            className="rounded-md border border-white/15 px-3 py-2 text-sm! font-medium! text-slate-200 hover:bg-white/5">
            Permissions
          </button>
          <button type="button" aria-label={`Remove ${member.email}`}
            onClick={() => {
              if (confirm(`Remove ${member.email} from this workspace?`)) onRemove();
            }}
            className="rounded-md px-3 py-2 text-sm! text-rose-300 hover:bg-rose-500/10">
            Remove
          </button>
          {editing && (
            <MemberPermissionsDialog workspaceId={editableWorkspaceId} member={member}
              onClose={(didSave) => { setEditing(false); setSaved(didSave); }} />
          )}
        </div>
      )}
    </div>
  );
}

function InvitationLink({ invitation, inline }: { invitation: InvitationWithToken; inline?: "view" | "regenerate" }) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  const link = `${window.location.origin}/invite/${encodeURIComponent(invitation.token)}`;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setStatus("copied");
    } catch {
      input.current?.focus();
      input.current?.select();
      setStatus("manual");
    }
  }

  return (
    <div className="mt-3 rounded-lg border border-cyan-400/20 bg-cyan-400/5 p-3">
      {inline ? (
        <p className="text-xs leading-5 text-slate-300">
          {inline === "regenerate" && <span className="font-semibold text-emerald-300" role="status">Link regenerated. </span>}
          Share this link privately. No email sent.
        </p>
      ) : (
        <>
          <p className="break-words text-sm text-slate-200">
            Share with <strong>{invitation.email}</strong>
          </p>
          <p className="mt-1 text-xs text-slate-400">
            <span className="capitalize">{invitation.role}</span> · Expires {formatDate(invitation.expiresAt)} · No email sent
          </p>
        </>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          ref={input}
          readOnly
          aria-label="Invitation link"
          value={link}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 grow basis-52 rounded-md border border-white/10 bg-obsidian px-3 py-2 font-mono text-xs text-slate-300"
        />
        <button type="button" onClick={copyLink} className="rounded-md border border-cyan-400/30 px-3 py-2 text-sm font-semibold text-cyan-200 hover:bg-cyan-400/10">
          {status === "copied" ? "Copied" : "Copy link"}
        </button>
      </div>
      <p role="status" className="mt-2 text-xs text-slate-300 empty:hidden">
        {status === "manual" && "The link is selected. Use your device’s Copy command to copy it."}
        {status === "copied" && "Invitation link copied."}
      </p>
    </div>
  );
}

function InvitationRow({
  invitation,
  action,
  link,
  expired,
}: {
  invitation: WorkspaceInvitation;
  action: ReturnType<typeof useInvitationAction>;
  link: InvitationWithToken | null;
  expired: boolean;
}) {
  const { id, email, role, expiresAt } = invitation;
  const request = action.variables;
  const current = request && request.action !== "create" && request.id === id;
  const pending = current && action.isPending ? request.action : null;
  const button = "min-h-10 rounded-md px-2.5 py-2 text-sm! font-medium! disabled:opacity-50";

  return (
    <div role="group" aria-label={`Invitation for ${email}`} className="px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 grow basis-60">
          <p className="break-all text-sm font-medium text-white">{email}</p>
          <p className="mt-1 text-xs leading-5 text-slate-400">
            <span className="capitalize">{role}</span> · Invited {new Date(invitation.createdAt).toLocaleDateString()} ·{" "}
            <span className={expired ? "text-amber-200" : undefined}>
              {expired ? "Expired" : "Expires"} {formatDate(expiresAt)}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!expired && (
            <button type="button" disabled={action.isPending} aria-expanded={!!link}
              onClick={() => link ? action.reset() : action.mutate({ action: "view", id })}
              className={button + " border border-cyan-400/25 bg-cyan-400/5 text-cyan-200 hover:bg-cyan-400/10"}>
              {pending === "view" ? "Loading…" : link ? "Hide link" : "View link"}
            </button>
          )}
          <button type="button" disabled={action.isPending} onClick={() => {
            if (confirm(`Regenerate the invitation link for ${email}? The old link will stop working immediately. The new link keeps the ${role} role and expires in 14 days.`)) {
              action.mutate({ action: "regenerate", id });
            }
          }} className={button + " border border-white/15 text-slate-200 hover:bg-white/5"}>
            {pending === "regenerate" ? "Regenerating…" : "Regenerate link"}
          </button>
          <button type="button" disabled={action.isPending} onClick={() => {
            if (confirm(`Revoke invitation for ${email}?`)) action.mutate({ action: "revoke", id });
          }} className={button + " text-rose-300 hover:bg-rose-500/10"}>
            {pending === "revoke" ? "Revoking…" : "Revoke"}
          </button>
        </div>
      </div>
      {current && action.error && <p role="alert" className="mt-2 text-sm text-rose-300">{action.error.message}</p>}
      {link && <InvitationLink key={link.id + link.expiresAt} invitation={link} inline={request?.action === "regenerate" ? "regenerate" : "view"} />}
    </div>
  );
}

/* ── Profile Section ─────────────────────────────────────────────────────── */

function ProfileSection({
  user,
  queryClient,
}: {
  user: NonNullable<AuthUser>;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(user.name ?? "");
  const [email, setEmail] = useState(user.email);
  const [image, setImage] = useState<string | null>(user.image ?? null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string; view?: boolean } | null>(null);

  const updateMutation = useMutation({
    mutationFn: (data: Partial<Pick<NonNullable<AuthUser>, "name" | "email" | "image" | "compactMode">>) =>
      fetchJson<Pick<NonNullable<AuthUser>, "id" | "name" | "email" | "image" | "compactMode">>("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: async (updated, changes) => {
      // PATCH returns profile fields only. Keep the current workspace and permissions intact.
      const { queryKey } = authQueryOptions;
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, current =>
        current?.id === updated.id ? { ...current, ...updated } : current,
      );
      const view = changes.compactMode !== undefined;
      setFeedback({ kind: "ok", text: view ? "View saved." : "Profile saved.", view });
    },
    onError: (err, changes) => {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Failed to save", view: changes.compactMode !== undefined });
    },
  });

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setFeedback({ kind: "error", text: "Image too large (max 2MB)." });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string") {
        setImage(result);
        updateMutation.mutate({ image: result });
      }
    };
    reader.readAsDataURL(file);
  }

  function handleRemoveImage() {
    setImage(null);
    updateMutation.mutate({ image: null });
  }

  function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const data: { name?: string | null; email?: string } = {};
    if (name !== (user.name ?? "")) data.name = name;
    if (email !== user.email) data.email = email;
    if (Object.keys(data).length === 0) {
      setFeedback({ kind: "ok", text: "No changes." });
      return;
    }
    updateMutation.mutate(data);
  }

  const initial = (name || user.email).charAt(0).toUpperCase();
  const updatingView = updateMutation.isPending && updateMutation.variables.compactMode !== undefined;

  return (
    <motion.section variants={fadeUp} className="settings-profile">
      <div className="settings-identity">
      {/* Avatar card */}
      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="font-display text-base font-bold text-white mb-1">Avatar</h2>
        <p className="text-sm text-slate-400 mb-5">
          Use a square PNG, JPG or WebP up to 2 MB.
        </p>
        <div className="flex items-center gap-5">
          <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-full ring-2 ring-white/10">
            {image ? (
              <img src={image} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-cyan-500/30 to-blue-500/30 text-2xl font-bold text-cyan-300">
                {initial}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={updateMutation.isPending}
              className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-400 transition-colors hover:bg-cyan-500/20 disabled:opacity-50"
            >
              Upload new
            </button>
            {image && (
              <button
                type="button"
                onClick={handleRemoveImage}
                disabled={updateMutation.isPending}
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-sm font-medium text-rose-400 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
              >
                Remove
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png, image/jpeg, image/webp"
              onChange={handleFile}
              className="hidden"
              aria-label="Upload avatar"
            />
          </div>
        </div>
      </article>

      {/* Profile form */}
      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="font-display text-base font-bold text-white mb-5">Profile</h2>
        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div>
            <label htmlFor="profile-name" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Name
            </label>
            <input
              id="profile-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/50"
            />
          </div>
          <div>
            <label htmlFor="profile-email" className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Email
            </label>
            <input
              id="profile-email"
              type="email"
              value={email}
              readOnly={user.hosted}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/50"
            />
          </div>
          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="work-control work-primary"
            >
              {updateMutation.isPending && !updatingView ? "Saving…" : "Save changes"}
            </button>
            {feedback && !feedback.view && (
              <p
                className={`text-xs font-medium ${
                  feedback.kind === "ok" ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {feedback.text}
              </p>
            )}
          </div>
        </form>
      </article>

      </div>
      <div className="settings-preferences">
      <article aria-labelledby="workspace-view-title" className="rounded-xl border border-white/10 bg-white/[0.03] p-5 sm:p-6">
        <h2 id="workspace-view-title" className="font-display text-base font-bold text-white">Workspace view</h2>
        <p className="mt-1 text-sm text-slate-400">Choose the navigation you see in every workspace.</p>
        <div role="group" aria-labelledby="workspace-view-title" className="mt-4 grid gap-3 sm:grid-cols-2">
          {[
            { compact: false, label: "Full", detail: "Grouped navigation, run activity, recent runs and all four work queues." },
            { compact: true, label: "Compact", detail: "Everyday links, assigned failures and active runs. Find the rest under More tools." },
          ].map(({ compact, label, detail }) => {
            const selected = !!user.compactMode === compact;
            return (
              <button key={label} type="button" aria-label={label} aria-pressed={selected}
                disabled={updateMutation.isPending}
                onClick={() => {
                  if (!selected) {
                    setFeedback(null);
                    updateMutation.mutate({ compactMode: compact });
                  }
                }}
                className={"flex items-start gap-3 rounded-lg border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 disabled:cursor-wait " +
                  (selected ? "border-cyan-300/60 bg-cyan-400/[.06] text-cyan-200" : "border-white/15 bg-black/10 text-slate-300 hover:border-white/30")}
              >
                <svg aria-hidden="true" width="40" height="32" viewBox="0 0 40 32" className="mt-0.5 shrink-0" fill="currentColor">
                  <rect x="1" y="1" width="38" height="30" rx="4" stroke="currentColor" fill="none" />
                  <path d="M10 1v30M4 6h3m-3 4h3m-3 4h3" stroke="currentColor" strokeLinecap="round" />
                  {!compact && <path d="M4 19h3m-3 4h3m-3 4h3" stroke="currentColor" strokeLinecap="round" />}
                  <path opacity=".55" d={compact ? "M14 6h21v8H14zm0 12h21v8H14z" : "M14 6h9v8h-9zm12 0h9v8h-9zM14 18h9v8h-9zm12 0h9v8h-9z"} />
                </svg>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{label}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-400">{detail}</span>
                </span>
                <span aria-hidden="true" className={"mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border " + (selected ? "border-cyan-300" : "border-white/30")}>
                  {selected && <span className="size-2 rounded-full bg-cyan-300" />}
                </span>
              </button>
            );
          })}
        </div>
        {(updatingView || feedback?.view) && (
          <p role={feedback?.kind === "error" ? "alert" : "status"} className={"mt-3 text-xs " + (feedback?.kind === "error" ? "text-rose-300" : "text-cyan-200")}>
            {updatingView ? "Saving view…" : feedback?.text}
          </p>
        )}
      </article>
      <article className="work-panel">
        <h2 className="font-display text-base font-bold text-white mb-2">Current workspace</h2>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <strong className="break-words min-w-0">{user.activeWorkspace?.name ?? user.workspace}</strong>
          <span className="work-count capitalize">{user.activeWorkspace?.role}</span>
        </div>
      </article>
      </div>
    </motion.section>
  );
}

/* ── API Keys Section ────────────────────────────────────────────────────── */

function ApiKeysSection({
  keys,
  queryClient,
}: {
  keys: ApiKeyRecord[];
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const [name, setName] = useState("");
  const [createdToken, setCreatedToken] = useState<{ token: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [scopes, setScopes] = useState<Array<"read" | "write" | "run" | "admin">>(["read", "run"]);

  const createMutation = useMutation({
    mutationFn: async (keyName: string): Promise<{ token: string; name: string }> => {
      const res = await fetch("/api/auth/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: keyName, scopes }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      return res.json();
    },
    onSuccess: (data) => {
      setCreatedToken({ token: data.token, name: data.name });
      setName("");
      queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/auth/api-keys/${id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    createMutation.mutate(name.trim());
  }

  async function copyToken() {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard rejection is fine - the token is still visible
    }
  }

  return (
    <motion.section variants={fadeUp} className="space-y-6">
      {/* Newly created token banner (one-time view) */}
      {createdToken && (
        <article className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-5">
          <div className="flex items-center justify-between gap-4 mb-3">
            <h3 className="font-display text-sm font-bold text-amber-300">
              New key &quot;{createdToken.name}&quot; - copy it now
            </h3>
            <button
              type="button"
              onClick={() => setCreatedToken(null)}
              className="text-xs text-slate-500 hover:text-white"
            >
              Dismiss
            </button>
          </div>
          <p className="text-xs text-slate-400 mb-3">
            This is the only time you&apos;ll see the full token. Store it somewhere safe.
          </p>
          <div className="flex gap-2">
            <code className="flex-1 truncate rounded-md border border-white/10 bg-obsidian/70 px-3 py-2 font-mono text-xs text-slate-200">
              {createdToken.token}
            </code>
            <button
              type="button"
              onClick={copyToken}
              className="shrink-0 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-400 transition-colors hover:bg-cyan-500/20"
            >
              {copied ? "Copied!" : "Copy"}
            </button>
          </div>
        </article>
      )}

      {/* Create form */}
      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="font-display text-base font-bold text-white mb-1">Generate API key</h2>
        <p className="text-sm text-slate-400 mb-4">
          Use API keys for CI/CD or programmatic access. Each key is shown once.
        </p>
        <form onSubmit={handleCreate} className="flex flex-wrap gap-2">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. CI pipeline"
            maxLength={60}
            aria-label="API key name"
            className="flex-1 min-w-[240px] rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/50"
          />
          <button
            type="submit"
            disabled={!name.trim() || scopes.length === 0 || createMutation.isPending}
            className="work-control work-primary"
          >
            {createMutation.isPending ? "Creating…" : "Create key"}
          </button>
          <div className="basis-full flex flex-wrap gap-2 pt-2">
            {(["read", "write", "run", "admin"] as const).map((scope) => (
              <label key={scope} className="flex items-center gap-2 rounded-md border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={(event) => setScopes((current) =>
                    event.target.checked
                      ? [...current, scope]
                      : current.filter((item) => item !== scope),
                  )}
                  className="accent-cyan-400"
                />
                {scope}
              </label>
            ))}
          </div>
        </form>
        {createMutation.isError && (
          <p className="mt-2 text-xs text-rose-400">
            {createMutation.error instanceof Error
              ? createMutation.error.message
              : "Failed to create key"}
          </p>
        )}
      </article>

      {/* Existing keys list */}
      <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
        <div className="border-b border-white/5 px-6 py-4">
          <h2 className="font-display text-base font-bold text-white">
            Your keys ({keys.length})
          </h2>
        </div>
        {keys.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            No API keys yet.
          </div>
        ) : (
          <ul className="divide-y divide-white/5">
            {keys.map((key) => (
              <li
                key={key.id}
                className="flex flex-wrap items-center gap-x-6 gap-y-2 px-6 py-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-3">
                    <span className="font-medium text-white">{key.name}</span>
                    <code className="rounded bg-white/5 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                      {key.prefix}…
                    </code>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-500">
                    <span>Created {formatDate(key.createdAt)}</span>
                    <span>Last used {formatDate(key.lastUsedAt)}</span>
                    <span>
                      Scopes {(() => {
                        try { return (JSON.parse(key.scopes) as string[]).join(", "); }
                        catch { return "legacy"; }
                      })()}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => revokeMutation.mutate(key.id)}
                  disabled={revokeMutation.isPending}
                  className="shrink-0 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-400 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </article>
    </motion.section>
  );
}

/* ── Reporters Section ───────────────────────────────────────────────────── */

type Framework = "playwright" | "cypress" | "jest" | "curl";

function ReportersSection() {
  const [framework, setFramework] = useState<Framework>("playwright");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const ingestUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/api/import`;

  async function copy(snippet: string, key: string) {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore
    }
  }

  const playwrightReporter = `# 1. Install the package
npm install --save-dev testimprint-playwright

# 2. playwright.config.ts
import { defineConfig } from "@playwright/test";

export default defineConfig({
  reporter: [
    ["list"],
    [
      "testimprint-playwright",
      {
        suiteName: "Smoke Tests",
        // apiUrl / apiKey can also come from TESTIMPRINT_API_URL / TESTIMPRINT_API_KEY env vars
      },
    ],
  ],
});

# 3. Run with the API key in env
TESTIMPRINT_API_KEY=qvk_your_api_key \\
TESTIMPRINT_API_URL=${ingestUrl} \\
npx playwright test`;

  const cypressReporter = `// cypress.config.ts
import { defineConfig } from "cypress";

const API_URL = process.env.TESTIMPRINT_API_URL || "${ingestUrl}";
const API_KEY = process.env.TESTIMPRINT_API_KEY!;

export default defineConfig({
  e2e: {
    setupNodeEvents(on) {
      on("after:run", async (results) => {
        const flat = results.runs.flatMap((run) =>
          run.tests.map((t) => ({
            title: t.title.join(" > "),
            file: run.spec.relative,
            status: t.state === "passed" ? "passed" : "failed",
            duration: t.duration,
            errorMessage: t.displayError ?? undefined,
          })),
        );
        await fetch(API_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: \`Bearer \${API_KEY}\`,
          },
          body: JSON.stringify({
            framework: "cypress",
            environment: process.env.NODE_ENV || "ci",
            browser: results.browserName,
            results: flat,
          }),
        });
      });
    },
  },
});`;

  const jestReporter = `// testimprint-reporter.js
class TestImprintReporter {
  constructor(globalConfig, options = {}) {
    this.apiUrl = options.apiUrl || process.env.TESTIMPRINT_API_URL || "${ingestUrl}";
    this.apiKey = options.apiKey || process.env.TESTIMPRINT_API_KEY;
  }

  async onRunComplete(_, results) {
    if (!this.apiKey) return;
    const flat = results.testResults.flatMap((file) =>
      file.testResults.map((t) => ({
        title: t.fullName,
        file: file.testFilePath,
        status: t.status === "passed" ? "passed" : t.status === "skipped" ? "skipped" : "failed",
        duration: t.duration,
        errorMessage: t.failureMessages?.[0],
      })),
    );
    await fetch(this.apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: \`Bearer \${this.apiKey}\`,
      },
      body: JSON.stringify({
        framework: "jest",
        environment: process.env.NODE_ENV || "ci",
        results: flat,
      }),
    });
  }
}
module.exports = TestImprintReporter;

// jest.config.js
// reporters: ["default", ["<rootDir>/testimprint-reporter.js", { /* options */ }]],`;

  const curlExample = `curl -X POST ${ingestUrl} \\
  -H "Authorization: Bearer qvk_YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "framework": "custom",
    "environment": "staging",
    "browser": "chromium",
    "targetUrl": "https://app.example.com",
    "suiteName": "Smoke Tests",
    "results": [
      {
        "title": "User can log in",
        "file": "tests/auth.spec.ts",
        "status": "passed",
        "duration": 4200,
        "steps": [
          { "title": "Open /login", "status": "passed", "duration": 320 },
          { "title": "Submit credentials", "status": "passed", "duration": 1200 }
        ]
      },
      {
        "title": "Cart total is correct",
        "status": "failed",
        "duration": 5500,
        "errorMessage": "Expected $42.00, received $41.99"
      }
    ]
  }'`;

  const snippets: Record<Framework, { label: string; code: string }> = {
    playwright: { label: "Playwright", code: playwrightReporter },
    cypress: { label: "Cypress", code: cypressReporter },
    jest: { label: "Jest", code: jestReporter },
    curl: { label: "cURL / Custom", code: curlExample },
  };

  return (
    <motion.section variants={fadeUp} className="space-y-6">
      <ReporterIntegrationPanel />
      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="font-display text-base font-bold text-white mb-1">Push test results from your CI</h2>
        <p className="text-sm text-slate-400 mb-4">
          Drop a small reporter into your test framework and every run sends results to TestImprint.
          Each test becomes a flow; each test execution becomes a run with full step-level history.
        </p>
        <div className="space-y-3">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
              Ingest URL
            </p>
            <div className="flex gap-2">
              <code className="flex-1 truncate rounded-md border border-white/10 bg-obsidian/70 px-3 py-2 font-mono text-xs text-slate-200">
                {ingestUrl}
              </code>
              <button
                type="button"
                onClick={() => copy(ingestUrl, "url")}
                className="shrink-0 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-400 hover:bg-cyan-500/20"
              >
                {copiedKey === "url" ? "Copied!" : "Copy"}
              </button>
            </div>
          </div>
          <div className="rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2.5 text-xs text-amber-300/90">
            Authenticate with an API key. Generate one in the <strong className="text-amber-200">API Keys</strong> tab,
            then expose it as <code className="rounded bg-amber-500/10 px-1 py-0.5 font-mono text-[11px]">TESTIMPRINT_API_KEY</code> in your CI.
          </div>
        </div>
      </article>

      <article className="rounded-xl border border-white/10 bg-white/[0.03] overflow-hidden">
        <div className="flex flex-wrap gap-1 border-b border-white/5 bg-white/[0.02] px-3 py-2">
          {(Object.keys(snippets) as Framework[]).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setFramework(id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                framework === id
                  ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                  : "text-slate-400 border border-transparent hover:bg-white/5 hover:text-white"
              }`}
            >
              {snippets[id].label}
            </button>
          ))}
        </div>
        <div className="relative">
          <pre className="max-h-[480px] overflow-auto px-5 py-4 font-mono text-[11px] leading-relaxed text-slate-300">
            <code>{snippets[framework].code}</code>
          </pre>
          <button
            type="button"
            onClick={() => copy(snippets[framework].code, framework)}
            className="absolute top-3 right-3 rounded-md border border-white/10 bg-obsidian/80 px-2.5 py-1 text-[11px] font-medium text-slate-300 backdrop-blur transition-colors hover:bg-white/10"
          >
            {copiedKey === framework ? "Copied!" : "Copy"}
          </button>
        </div>
      </article>

      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h3 className="font-display text-sm font-bold text-white mb-2">Payload reference</h3>
        <p className="text-sm text-slate-400 mb-4">
          The reporter snippets above conform to this normalized payload. You can also POST it directly.
        </p>
        <ul className="space-y-1.5 text-xs text-slate-400">
          <li><code className="font-mono text-cyan-300">framework</code> - playwright | cypress | jest | mocha | vitest | pest | phpunit | junit | custom</li>
          <li><code className="font-mono text-cyan-300">environment</code> - string, defaults to <code className="text-slate-500">ci</code></li>
          <li><code className="font-mono text-cyan-300">browser</code> - optional string identifying the execution browser; defaults to <code className="text-slate-500">external</code></li>
          <li><code className="font-mono text-cyan-300">suiteName</code> - optional; results are grouped into a Suite by this name</li>
          <li><code className="font-mono text-cyan-300">results[]</code> - array of tests with <code className="text-slate-500">title, status, duration, errorMessage, steps[]</code></li>
        </ul>
      </article>
    </motion.section>
  );
}



/* ── Public dashboard Section ─────────────────────────────────────────── */

type DashboardConfig = {
  slug: string;
  enabled: boolean;
  passwordSet: boolean;
  includedSuiteIds: string[];
  showFailureDetails: boolean;
  viewCount: number;
  updatedAt: string;
};

function PublicDashboardSection({
  queryClient,
}: {
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const { data: config, isLoading } = useQuery({
    queryKey: ["workspace-dashboard"],
    queryFn: () => fetchJson<DashboardConfig>("/api/workspaces/dashboard"),
  });
  const { data: suites = [] } = useQuery(suitesQueryOptions());

  // Local form state — initialized from server, edited in-place, saved on
  // demand. We don't auto-save because the slug change has uniqueness
  // implications and we don't want every keystroke triggering a 409.
  const [slug, setSlug] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [includedSuiteIds, setIncludedSuiteIds] = useState<string[]>([]);
  const [showFailureDetails, setShowFailureDetails] = useState(true);
  const [password, setPassword] = useState("");
  const [removePassword, setRemovePassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!config) return;
    setSlug(config.slug);
    setEnabled(config.enabled);
    setIncludedSuiteIds(config.includedSuiteIds);
    setShowFailureDetails(config.showFailureDetails);
  }, [config]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        slug,
        enabled,
        showFailureDetails,
        includedSuiteIds,
      };
      // Password handling — see the PUT endpoint comment for the
      // tri-state contract this maps to.
      if (removePassword) body.password = null;
      else if (password.trim()) body.password = password.trim();

      const res = await fetch("/api/workspaces/dashboard", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }
      return res.json() as Promise<DashboardConfig>;
    },
    onSuccess: () => {
      setError(null);
      setPassword("");
      setRemovePassword(false);
      queryClient.invalidateQueries({ queryKey: ["workspace-dashboard"] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Save failed");
    },
  });

  function toggleSuite(id: string) {
    setIncludedSuiteIds((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id],
    );
  }

  async function copyLink() {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}/d/${config.slug}`,
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  }

  if (isLoading || !config) {
    return (
      <p className="text-sm text-slate-500 animate-pulse">Loading…</p>
    );
  }

  const publicUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/d/${config.slug}`;

  return (
    <motion.section variants={fadeUp} className="space-y-6">
      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6">
        <h2 className="font-display text-base font-bold text-white mb-1">
          Public QA dashboard
        </h2>
        <p className="text-sm text-slate-400 mb-4">
          A read-only summary of your team&rsquo;s QA health you can share publicly. Includes pass rate, daily trend, top failing flows with AI triage, and visual drift &mdash; no login required for viewers.
        </p>

        {/* Status + URL row */}
        <div className="rounded-lg border border-white/10 bg-obsidian/40 p-4 space-y-3">
          <div className="flex items-center gap-3">
            <span
              className={`h-2 w-2 rounded-full ${config.enabled ? "bg-emerald-400" : "bg-slate-500"}`}
            />
            <span className="text-sm font-medium text-white">
              {config.enabled ? "Published" : "Not published"}
            </span>
            <span className="ml-auto text-xs text-slate-500">
              {config.viewCount} view{config.viewCount === 1 ? "" : "s"}
            </span>
          </div>
          {config.enabled && (
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-md border border-white/10 bg-obsidian/70 px-3 py-2 font-mono text-xs text-slate-200">
                {publicUrl}
              </code>
              <a
                href={publicUrl}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 rounded-md border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/10"
              >
                Open
              </a>
              <button
                type="button"
                onClick={copyLink}
                className="shrink-0 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-400 hover:bg-cyan-500/20"
              >
                {copied ? "Copied!" : "Copy"}
              </button>
            </div>
          )}
        </div>
      </article>

      <article className="rounded-xl border border-white/10 bg-white/[0.03] p-6 space-y-5">
        <h3 className="font-display text-sm font-bold text-white">Configuration</h3>

        {/* Enabled toggle */}
        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="mt-1 h-4 w-4 rounded border-white/20 bg-slate-900 accent-cyan-500"
          />
          <div className="min-w-0">
            <p className="text-sm font-medium text-white">Enable public dashboard</p>
            <p className="text-[11px] text-slate-500">
              When off, the URL returns 404 even with the right slug.
            </p>
          </div>
        </label>

        {/* Slug */}
        <div>
          <label htmlFor="dash-slug" className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            URL slug
          </label>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 shrink-0 font-mono">
              {typeof window !== "undefined" ? window.location.origin : ""}/d/
            </span>
            <input
              id="dash-slug"
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
              maxLength={60}
              className="flex-1 rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm font-mono text-white placeholder-slate-500 outline-none focus:border-cyan-500/50"
            />
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Lowercase letters, digits, hyphens. 3&ndash;60 characters.
          </p>
        </div>

        {/* Suite picker */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Included suites
          </p>
          <p className="text-[11px] text-slate-500 mb-2">
            Empty = include all suites. Pick specific ones to keep the public view focused.
          </p>
          {suites.length === 0 ? (
            <p className="text-xs text-slate-500 italic">
              No suites in this workspace yet. The dashboard will show all runs until you add some.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {suites.map((s) => {
                const on = includedSuiteIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSuite(s.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      on
                        ? "border border-cyan-500/40 bg-cyan-500/15 text-cyan-300"
                        : "border border-white/10 bg-white/5 text-slate-400 hover:bg-white/10"
                    }`}
                  >
                    {s.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Stakeholder mode */}
        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={showFailureDetails}
            onChange={(e) => setShowFailureDetails(e.target.checked)}
            className="mt-1 h-4 w-4 rounded border-white/20 bg-slate-900 accent-cyan-500"
          />
          <div className="min-w-0">
            <p className="text-sm font-medium text-white">Show failure details</p>
            <p className="text-[11px] text-slate-500">
              When off, raw error messages and selectors are hidden. AI triage summaries stay visible (they&rsquo;re written for non-technical readers).
            </p>
          </div>
        </label>

        {/* Password */}
        <div>
          <p className="block text-[10px] font-semibold uppercase tracking-widest text-slate-500 mb-1.5">
            Password
          </p>
          <p className="text-[11px] text-slate-500 mb-2">
            {config.passwordSet
              ? "A password is currently set. Type a new one to replace it, or check 'Remove password' below."
              : "Optional &mdash; if set, viewers must enter the password to load the dashboard."}
          </p>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={config.passwordSet ? "Type new password to change" : "Set a password"}
            disabled={removePassword}
            className="w-full rounded-lg border border-white/10 bg-obsidian/50 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-cyan-500/50 disabled:opacity-40"
          />
          {config.passwordSet && (
            <label className="mt-2 flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={removePassword}
                onChange={(e) => {
                  setRemovePassword(e.target.checked);
                  if (e.target.checked) setPassword("");
                }}
                className="h-3.5 w-3.5 rounded border-white/20 bg-slate-900 accent-rose-500"
              />
              Remove password (make dashboard publicly accessible)
            </label>
          )}
        </div>

        {error && (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className="rounded-lg bg-cyan-500 px-5 py-2 text-sm font-bold !text-slate-900 hover:bg-cyan-400 disabled:opacity-50"
          >
            {saveMutation.isPending ? "Saving…" : "Save changes"}
          </button>
        </div>
      </article>
    </motion.section>
  );
}
