import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { AppEnv } from "./middleware";
import { isHosted } from "./deployment";

// Only reviewed endpoints are enabled in the beta. Use the router's registered
// pattern so a parameter value can never select a different capability.
const reads = new Set([
  "auth/google/start", "auth/google/callback", "auth/google/status",
  "auth/sso/mine", "auth/sso/:id/test", "auth/sso/:id/link", "auth/sso/:id/start", "auth/sso/:id/callback",
  "quality/admin/sso", "hosted/pilot", "hosted/administration",
  "auth/signup-policy", "auth/me", "auth/whoami", "auth/api-keys", "hosted/usage",
  "navbar/resource", "navbar/activity", "addons", "stats", "locations", "schedules",
  "projects",
  "releases", "releases/:id", "test-plans", "test-plans/:id", "requirements", "requirements/:id",
  "test-plans/:id/cases/:caseId/history",
  "onboarding/status", "healing", "device-profiles", "case-library", "sync/members",
  "definitions/:type/:id", "governance", "governance/audit", "team-studio",
  "quality/security-reports", "quality/security-runs", "quality/security-sboms", "quality/security-sboms/:id", "quality/security-sboms/:id/components/:index", "security-defects/:reportId",
  "security-advisories/:reportId/:index",
  "security-guidance/:reportId/:index",
  "quality/admin/audit", "quality/overview", "quality/policy", "quality/assignees",
  "quality/clusters", "quality/compare", "quality/compare/last-passing/:runId",
  "quality/visual-reviews", "quality/fragments", "quality/datasets", "quality/suites/:id/execution",
  "test-cases", "test-cases/coverage", "test-cases/:id", "test-cases/io/export",
  "device-lab/devices", "device-lab/apps", "browser-cloud", "data-lifecycle/factories",
  "data-lifecycle/pools", "data-lifecycle/sessions", "ai/status", "integrations",
  "openapi.json", "openapi.yaml", "platform-workbench/search", "automation/targets",
  "environments", "environments/:id/variables", "workspaces", "workspaces/:id/members",
  "workspaces/:id/invitations", "workspaces/:id/invitations/:invitationId/link",
  "workspaces/invitations/:token", "workspaces/:id/ownership",
  "flows", "flows/:id", "flows/:id/preview", "flows/:id/export/playwright", "flows/:id/snapshot",
  "suites", "suites/:id", "suites/:id/schedules", "runs", "runs/analytics", "runs/history",
  "runs/:id", "runs/:id/context", "runs/:id/artifacts", "runs/:id/artifacts/:artifactId/download",
  "runs/:id/steps/:index/image", "runs/:id/inspector", "runs/:id/inspector/snapshots/:snapshotId",
  "runs/:id/inspector/snapshots/:snapshotId/compare", "reports/imports", "reports/runs/:id/junit",
  "reports/suites/:id/batches", "reports/suites/:id/junit",
]);

const writes = new Set([
  "POST auth/google/link", "POST quality/admin/sso", "PATCH quality/admin/sso/:id", "DELETE quality/admin/sso/:id",
  "POST ai-studio/preview", "PUT hosted/pilot",
  "POST hosted/administration/requests", "PUT hosted/administration/ai",
  "POST auth/signup-code", "POST auth/signup", "POST auth/signin", "POST auth/signout",
  "POST auth/forgot-password", "POST auth/reset-password", "PATCH auth/me",
  "POST auth/desktop-handoff", "POST auth/desktop-exchange",
  "POST auth/api-keys", "DELETE auth/api-keys/:id", "POST navbar/resources",
  "POST projects", "PATCH projects/:id", "DELETE projects/:id", "POST projects/move",
  "POST projects/assign-unassigned",
  "POST onboarding/events", "POST onboarding/dismiss", "POST onboarding/restore",
  "POST onboarding/seed", "DELETE onboarding/seed",
  "PATCH workspaces/:id", "POST workspaces/switch", "PATCH workspaces/:id/members/:memberId",
  "DELETE workspaces/:id/members/:memberId", "POST workspaces/:id/invitations",
  "POST workspaces/:id/invitations/:invitationId/regenerate",
  "DELETE workspaces/:id/invitations/:invitationId", "POST workspaces/invitations/:token/accept",
  "POST workspaces/:id/invitations/bulk", "POST workspaces/:id/ownership",
  "POST workspaces/:id/ownership/:transferId/:action",
  "POST environments", "PATCH environments/:id", "DELETE environments/:id",
  "POST environments/:id/variables", "PATCH environments/:id/variables/:varId",
  "DELETE environments/:id/variables/:varId", "POST environments/:id/variables/:varId/reveal",
  "POST flows", "PATCH flows/:id", "DELETE flows/:id", "POST flows/:id/run",
  "POST flows/:id/snapshot", "DELETE flows/:id/snapshot",
  "POST suites", "PATCH suites/:id", "DELETE suites/:id", "POST suites/:id/flows",
  "DELETE suites/:id/flows/:flowId", "POST suites/:id/run", "POST suites/:id/schedules",
  "PATCH suites/:id/schedules/:scheduleId", "DELETE suites/:id/schedules/:scheduleId",
  "POST quality/security-reports", "POST quality/security-sboms", "POST quality/security-sboms/:id/advisories", "PUT quality/security-policy",
  "POST security-defects/:reportId", "PATCH security-defects/:reportId/:index",
  "POST security-guidance/:reportId/:index", "PUT security-guidance/consent",
  "PUT quality/suites/:id/execution", "POST runs/:id/inspector/assertions",
  "POST locations", "PATCH locations/:id", "POST locations/:id/rotate-enrollment-token",
  "POST connectors/enroll", "POST connectors/heartbeat", "POST connectors/jobs/claim",
  "POST connectors/jobs/:runId/heartbeat", "POST connectors/jobs/:runId/evidence",
  "POST connectors/jobs/:runId/complete", "POST connectors/data-lifecycle/cleanup/claim",
  "POST import", "POST import/junit", "POST test-cases", "POST test-cases/from-flow/:flowId",
  "POST releases", "PATCH releases/:id", "DELETE releases/:id",
  "POST test-plans", "PATCH test-plans/:id", "DELETE test-plans/:id",
  "POST test-plans/:id/cases", "DELETE test-plans/:id/cases/:caseId",
  "POST test-plans/:id/cases/:caseId/refresh", "PATCH test-plans/:id/cases/:caseId",
  "POST requirements", "PATCH requirements/:id", "DELETE requirements/:id",
  "POST requirements/:id/cases", "POST requirements/:id/cases/:linkId/refresh",
  "DELETE requirements/:id/cases/:linkId",
  "PATCH test-cases/:id", "DELETE test-cases/:id", "POST test-cases/:id/results",
  "POST test-cases/:id/steps", "PATCH test-cases/:id/steps/:stepId", "DELETE test-cases/:id/steps/:stepId",
]);

export const hostedPolicy: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!isHosted()) return next();
  c.header("Cache-Control", "private, no-store");
  const method = c.req.method === "HEAD" ? "GET" : c.req.method;
  const route = matchedRoutes(c).find(item => item.method === method);
  const path = route?.path.slice("/api/".length) ?? "";
  const read = method === "GET";
  if (!route || !(read ? reads.has(path) : writes.has(method + " " + path))) {
    return c.json({ error: "This feature is unavailable in the hosted beta." }, 403);
  }
  const origin = c.req.header("Origin");
  if (!read && origin && origin !== process.env.PUBLIC_APP_URL) {
    return c.json({ error: "Use the configured TestImprint origin." }, 403);
  }
  await next();
  c.header("Cache-Control", "private, no-store");
};
