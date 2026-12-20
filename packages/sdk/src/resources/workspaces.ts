import type { TestImprintClient } from "../client.js";
import type {
  WorkspaceSummary,
  ActiveWorkspace,
  WorkspaceMember,
  WorkspaceMemberAccess,
  WorkspaceMemberUpdate,
  WorkspaceInvitation,
  WorkspaceInvitationLink,
} from "../types.js";

export class WorkspacesResource {
  constructor(private client: TestImprintClient) {}

  list(): Promise<WorkspaceSummary[]> {
    return this.client.request("GET", "/api/workspaces");
  }

  /** Requires a user session. */
  create(input: { name: string }): Promise<WorkspaceSummary> {
    return this.client.request("POST", "/api/workspaces", { body: input });
  }

  rename(id: string, name: string): Promise<{ id: string; name: string; slug: string }> {
    return this.client.request("PATCH", `/api/workspaces/${encodeURIComponent(id)}`, { body: { name } });
  }

  /** Re-mint the active session JWT pinned to a different workspace (cookie auth only). */
  switch(workspaceId: string): Promise<ActiveWorkspace> {
    return this.client.request("POST", "/api/workspaces/switch", { body: { workspaceId } });
  }

  listMembers(id: string): Promise<WorkspaceMember[]> {
    return this.client.request("GET", `/api/workspaces/${encodeURIComponent(id)}/members`);
  }

  /** Owner only. Supplied overrides replace the entire map. Pass {} to reset them. */
  updateMember(id: string, memberId: string, input: WorkspaceMemberUpdate): Promise<WorkspaceMemberAccess> {
    return this.client.request(
      "PATCH",
      `/api/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
      { body: input },
    );
  }

  removeMember(id: string, memberId: string): Promise<void> {
    return this.client.request(
      "DELETE",
      `/api/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
    );
  }

  listInvitations(id: string): Promise<WorkspaceInvitation[]> {
    return this.client.request("GET", `/api/workspaces/${encodeURIComponent(id)}/invitations`);
  }

  invite(id: string, email: string, role?: WorkspaceMemberUpdate["role"]): Promise<WorkspaceInvitationLink> {
    return this.client.request("POST", `/api/workspaces/${encodeURIComponent(id)}/invitations`, {
      body: { email, role },
    });
  }

  /** Owner session only. Viewing the token leaves the current expiration unchanged. */
  getInvitationLink(id: string, invitationId: string): Promise<WorkspaceInvitationLink> {
    return this.client.request(
      "GET",
      `/api/workspaces/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitationId)}/link`,
    );
  }

  /** Owner session only. Immediately replaces the old link with one valid for 14 days. */
  regenerateInvitationLink(id: string, invitationId: string): Promise<WorkspaceInvitationLink> {
    return this.client.request(
      "POST",
      `/api/workspaces/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitationId)}/regenerate`,
    );
  }

  revokeInvitation(id: string, invitationId: string): Promise<void> {
    return this.client.request(
      "DELETE",
      `/api/workspaces/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitationId)}`,
    );
  }
}
