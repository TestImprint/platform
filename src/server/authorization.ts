import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "./middleware";
import {
  isPermissionOverrides,
  normalizeWorkspaceRole,
  workspacePermissions,
  type WorkspacePermission,
} from "../lib/permissions";

export { WORKSPACE_ROLES, hasWorkspacePermission, normalizeWorkspaceRole, type WorkspacePermission, type WorkspaceRole } from "../lib/permissions";

// Operator configuration only. Neither workspace roles nor mutable email
// addresses grant recovery access. An empty list disables it.
export function isSuperAdmin(userId: string) {
  return !!userId && (process.env.TESTIMPRINT_SUPER_ADMIN_IDS ?? "")
    .split(",").some(id => id.trim() === userId);
}

export function memberAccess(member: { role: string; permissionOverrides: string }) {
  const role = normalizeWorkspaceRole(member.role);
  let stored: unknown;
  try {
    stored = JSON.parse(member.permissionOverrides);
  } catch {
    // Corrupt overrides could contain denials. Never restore write access implicitly.
  }
  if (role === "owner") return { role, permissionOverrides: {}, permissions: workspacePermissions(role) };
  if (!isPermissionOverrides(stored) || (role === "viewer" && member.role !== "viewer")) {
    return { role, permissionOverrides: {}, permissions: workspacePermissions("viewer") };
  }
  return { role, permissionOverrides: stored, permissions: workspacePermissions(role, stored) };
}

export function requireWorkspacePermission(...permissions: [WorkspacePermission, ...WorkspacePermission[]]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const missing = permissions.find(permission => !c.get("workspacePermissions").includes(permission));
    if (missing) {
      return c.json({ error: `This action requires ${missing} permission.` }, 403);
    }
    await next();
  });
}

// Alert URLs can contain credentials. Only schedule managers may read them.
export function canReadWebhook(c: Context<AppEnv>) {
  const scopes = c.get("apiKeyScopes");
  return c.get("workspacePermissions").includes("schedules:manage")
    && (scopes.includes("*") || scopes.includes("write"));
}

export const API_KEY_SCOPES = ["read", "write", "run", "admin"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export function parseApiKeyScopes(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) && value.every((item) => typeof item === "string")
      ? value
      : [];
  } catch {
    return [];
  }
}

export function requiredApiScope(method: string, path: string): ApiKeyScope {
  if (/^\/api\/automation-studio\/(?:reply|messages)(?:\/|$)/.test(path)) return "run";
  if (/^\/api\/automation-studio\/contracts\/compare\/?$/.test(path)) return "read";
  if (/\/flows\/[^/]+\/export\/playwright(?:\/|$)/.test(path)) return "write";
  if (/^\/api\/qase\/cases\/?$/.test(path)) return "write";
  if (/^\/api\/runs\/[^/]+\/share(?:\/|$)/.test(path)) return "write";
  if ((method === "GET" || method === "HEAD") && /^\/api\/integrations\/events\/?$/.test(path)) return "read";
  if (/^\/api\/(?:github-app|integrations|auth\/api-keys|quality\/admin|workspaces\/dashboard)(?:\/|$)/.test(path)) return "admin";
  if (method === "GET" || method === "HEAD") return "read";
  if (/^\/api\/quality\/security-(?:scans|schedules)(?:\/|$)/.test(path)) return "admin";
  if (/^\/api\/(?:locations|workspaces|quality\/(?:policy|security-policy|notifications|suites\/[^/]+\/execution)|environments\/[^/]+\/variables\/[^/]+\/reveal)(?:\/|$)/.test(path)) return "admin";
  if (/^\/api\/quality\/clusters\/[^/]+\/rerun\/?$/.test(path)) return "run";
  if (/^\/api\/test-cases(?:\/|$)/.test(path)) return "write";
  if (/^\/api\/qase\/(connection|verify)(?:\/|$)/.test(path)) return "admin";
  if (/^\/api\/(qase|sync)\//.test(path)) return "write";
  // Add-on IDs such as "run" must not select a different capability.
  if (/^\/api\/addons(?:\/|$)/.test(path)) return "admin";
  if (/\/quality-lab\/jobs(?:\/|$)|\/data-streams\/jobs(?:\/|$)/.test(path)) return "run";
  if (/\/platform-workbench\/recover(?:\/|$)|\/platform-ops(?:\/|$)|\/data-streams\/connections(?:\/|$)/.test(path)) return "admin";
  if (/\/browser-cloud(?:\/|$)/.test(path)) return "admin";
  if (/\/team-lab\/drafts\/[^/]+\/validate(?:\/|$)|\/investigations\/(?:sessions|experiments)(?:\/|$)/.test(path)) return "run";
  if (/\/team-lab\/(?:drafts\/[^/]+\/review|packs)(?:\/|$)/.test(path)) return "admin";
  if (/\/testing-services\//.test(path)) {
    if (/\/approve-baseline(?:\/|$)/.test(path)) return "admin";
    if (/\/(?:compare)(?:\/|$)/.test(path)) return "read";
    if (/\/(?:run|verify|discover|wait|totp|messages)(?:\/|$)/.test(path)) return "run";
    if (/\/contracts(?:\/|$)/.test(path)) return "write";
    return "admin";
  }
  if (/\/impact\/preview(?:\/|$)/.test(path)) return "read";
  if (/\/device-lab\/studio\/setup(?:\/|$)/.test(path)) return "admin";
  if (/\/device-lab\/studio\/sessions\/[^/]+\/save(?:\/|$)/.test(path)) return "write";
  if (/\/device-lab\/studio(?:\/|$)/.test(path)) return "run";
  if (/\/device-lab\/sessions(?:\/|$)/.test(path)) return "run";
  if (/\/run(?:\/|$)|\/launch(?:\/|$)|\/import(?:\/|$)/.test(path)) return "run";
  if (/\/data-lifecycle\/(?:factories|pools|accounts|sessions|leases)(?:\/|$)|\/impact\/rules(?:\/|$)|\/device-lab\/(?:providers|devices|apps)(?:\/|$)|\/defects\/connections(?:\/|$)|\/device-profiles(?:\/|$)/.test(path)) {
    return "admin";
  }
  return "write";
}
