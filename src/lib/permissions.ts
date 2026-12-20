/** Shared by the server's authorization checks and the Team access editor. */
export const WORKSPACE_ROLES = ["owner", "admin", "editor", "viewer"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

// Each entry names the least privileged role that receives it by default.
// Read access and ownership privileges are intentionally outside this catalog.
export const PERMISSION_CATALOG = [
  { group: "Test library", key: "flows:write", label: "Edit flows", description: "Create, record, change and restore flows and author lab checks.", from: "editor" },
  { group: "Test library", key: "flows:delete", requires: "flows:write", label: "Delete flows", description: "Remove flows and their run history. Requires Edit flows.", from: "editor" },
  { group: "Test library", key: "cases:write", label: "Edit test cases", description: "Create, import, update and restore manual test cases.", from: "editor" },
  { group: "Test library", key: "cases:delete", requires: "cases:write", label: "Delete test cases", description: "Remove cases or merge duplicates. Requires Edit test cases.", from: "editor" },
  { group: "Test library", key: "suites:write", label: "Edit suites", description: "Create and organize suites and their flows.", from: "editor" },
  { group: "Test library", key: "suites:delete", requires: "suites:write", label: "Delete suites", description: "Remove suites. Requires Edit suites and, for scheduled suites, Manage schedules.", from: "editor" },
  { group: "Test library", key: "planning:write", label: "Edit test plans and releases", description: "Maintain requirements, releases and test plans. Final approval also requires Manage quality.", from: "editor" },
  { group: "Runs and results", key: "runs:execute", label: "Execute runs", description: "Launch and rerun tests, operate devices and run lab jobs.", from: "editor" },
  { group: "Runs and results", key: "schedules:manage", label: "Manage schedules", description: "Remove schedules or, with Execute runs, create and edit recurring runs.", from: "editor" },
  { group: "Runs and results", key: "runs:review", label: "Review results", description: "Triage failures, record manual results and contribute to team reviews.", from: "editor" },
  { group: "Runs and results", key: "runs:share", label: "Share runs", description: "View, create and revoke public links to run evidence.", from: "editor" },
  { group: "Runs and results", key: "defects:manage", label: "Manage defects", description: "File issues, refresh linked defects and reopen them.", from: "editor" },
  { group: "Workspace tools", key: "environments:manage", label: "Manage environments", description: "Edit environments and variables. Only owners can reveal secrets.", from: "editor" },
  { group: "Workspace tools", key: "locations:manage", label: "Manage private locations", description: "Maintain connectors and rotate enrollment tokens.", from: "admin" },
  { group: "Workspace tools", key: "integrations:manage", label: "Manage integrations", description: "Configure connections, notifications, devices and the public dashboard.", from: "admin" },
  { group: "Workspace tools", key: "addons:manage", label: "Manage add-ons", description: "Install, enable and remove workspace add-ons.", from: "admin" },
  { group: "Workspace tools", key: "quality:manage", label: "Manage quality", description: "Set quality policy, approve changes and manage testing services, data and external engines.", from: "admin" },
  { group: "Workspace tools", key: "operations:manage", label: "Manage operations", description: "Manage backups, Git delivery, monitoring, recovery and secret rotation.", from: "admin" },
] as const;

export type CustomPermission = (typeof PERMISSION_CATALOG)[number]["key"];
export type PermissionOverrides = Partial<Record<CustomPermission, boolean>>;
export type WorkspacePermission = CustomPermission | "read" | "workspace:manage" | "members:manage";

const customKeys = new Set<string>(PERMISSION_CATALOG.map(({ key }) => key));

export function isPermissionOverrides(value: unknown): value is PermissionOverrides {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.entries(value).every(([key, allowed]) => customKeys.has(key) && typeof allowed === "boolean");
}

export function normalizeWorkspaceRole(role: string): WorkspaceRole {
  if (role === "member") return "editor";
  if (role === "owner" || role === "admin" || role === "editor") return role;
  return "viewer";
}

export function workspacePermissions(role: WorkspaceRole, overrides: PermissionOverrides = {}): WorkspacePermission[] {
  const permissions: WorkspacePermission[] = ["read"];
  if (role === "owner") permissions.push("workspace:manage", "members:manage");
  for (const { key, from } of PERMISSION_CATALOG) {
    const inherited = role === "admin" || (role === "editor" && from === "editor");
    if (role === "owner" || (overrides[key] ?? inherited)) permissions.push(key);
  }
  return permissions;
}

export function hasWorkspacePermission(role: WorkspaceRole, permission: WorkspacePermission): boolean {
  return workspacePermissions(role).includes(permission);
}

export function can(
  workspace: { role: WorkspaceRole; permissions?: readonly WorkspacePermission[] } | null | undefined,
  permission: WorkspacePermission,
): boolean {
  return !!workspace && (workspace.permissions?.includes(permission) ?? hasWorkspacePermission(workspace.role, permission));
}
