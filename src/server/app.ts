import { governanceRoutes } from "./routes/governance";
import { updateCenterRoutes } from "./routes/update-center";
import { guardUpdateMaintenance } from "./update-maintenance";
import { deviceLabRoutes } from "./routes/device-lab";
import { deviceConnectorRoutes } from "./routes/device-connector";
import { deviceStudioRoutes, deviceStudioConnectorRoutes } from "./routes/device-studio";
import { managedDataRoutes, managedDataConnectorRoutes } from "./routes/managed-data";
import { impactRoutes } from "./routes/change-impact";
import { investigationLabRoutes } from "./routes/investigation-lab";
import { runnerLabRoutes } from "./routes/runner-lab";
import { testingServicesRoutes, testingServicesReceiverRoutes } from "./routes/testing-services";
import { teamLabRoutes } from "./routes/team-lab";
import { teamRoutes, briefRoutes } from "./routes/team-studio";
import { caseLibraryRoutes } from "./routes/case-library";
import { aiStudioRoutes } from "./routes/ai-studio";
import { automationStudioRoutes } from "./routes/automation-studio";
import { runInspectorRoutes, runObservationConnectorRoutes } from "./routes/run-inspector";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { getMimeType } from "hono/utils/mime";
import { type AppEnv, requireAuth } from "./middleware";
import { isHosted } from "./deployment";
import { hostedPolicy } from "./hosted-policy";
import { hostedRunUsage } from "./hosted-quotas";
import { hostedRunnerLocationId } from "./hosted-runners";
import { MAX_ADDON_BYTES } from "../lib/addons";
import { auditMutations, redactRequestSecrets } from "./audit";
import { addonRoutes } from "./routes/addons";
import { assertionRoutes } from "./routes/assertions";
import { aiSettingsRoutes } from "./routes/ai-settings";
import { hostedPilotRoutes } from "./routes/hosted-pilot";
import { googleAuthRoutes } from "./routes/google-auth";
import { authRoutes } from "./routes/auth";
import { connectorRoutes } from "./routes/connectors";
import { environmentRoutes } from "./routes/environments";
import { flowGenerationRoutes } from "./routes/flow-generation";
import { projectRoutes } from "./routes/projects";
import { flowRoutes } from "./routes/flows";
import { healingRoutes } from "./routes/healing";
import { importRoutes } from "./routes/import";
import { reportRoutes } from "./routes/reports";
import { automationRoutes } from "./routes/automation";
import { browserCloudRoutes } from "./routes/browser-cloud";
import { qualityLabRoutes } from "./routes/quality-lab";
import { securityScanScheduleRoutes } from "./routes/security-scan-schedules";
import { securityAdvisoryRoutes } from "./routes/security-advisories";
import { securitySbomRoutes } from "./routes/security-sboms";
import { platformOpsRoutes } from "./routes/platform-ops";
import { dataStreamRoutes } from "./routes/data-streams";
import { platformWorkbenchRoutes } from "./routes/platform-workbench";
import { integrationRoutes } from "./routes/integrations";
import { githubAppRoutes } from "./routes/github-app";
import { syncRoutes } from "./routes/sync";
import { qaseRoutes } from "./routes/qase";
import { defectRoutes } from "./routes/defects";
import { definitionRoutes } from "./routes/definitions";
import { deviceProfileRoutes } from "./routes/device-profiles";
import { releaseRoutes, testPlanRoutes, requirementRoutes } from "./routes/releases";
import { locationRoutes } from "./routes/locations";
import { onboardingRoutes } from "./routes/onboarding";
import { openapiRoutes } from "./routes/openapi";
import { publicRoutes } from "./routes/public";
import { securityDefectRoutes } from "./routes/security-defects";
import { securityGuidanceRoutes } from "./routes/security-guidance";
import { qualityRoutes } from "./routes/quality";
import { qualityAdminRoutes } from "./routes/quality-admin";
import { qualityLibraryRoutes } from "./routes/quality-library";
import { runRoutes } from "./routes/runs";
import { scimRoutes } from "./routes/scim";
import { scheduleRoutes } from "./routes/schedules";
import { statsRoutes } from "./routes/stats";
import { navbarRoutes } from "./routes/navbar";
import { suiteRoutes } from "./routes/suites";
import { testCaseRoutes } from "./routes/test-cases";
import { workspaceRoutes } from "./routes/workspaces";
import { ownershipRoutes } from "./routes/ownership";
import { ssoRoutes } from "./routes/sso";
import { collectHttpMetrics, prometheusMetrics, readiness } from "./observability";

const MAX_API_BODY_BYTES = 40 * 1024 * 1024;

function htmlContentSecurityPolicy(requestUrl: string): string {
  // Some browsers need an explicit WebSocket source even for the page's own host.
  const connections = new Set(["'self'"]);
  for (const value of [requestUrl, process.env.PUBLIC_APP_URL]) {
    if (!value) continue;
    let url: URL;
    try { url = new URL(value); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
    // Only literal hosts belong in this directive, never wildcard sources.
    if (!/^(?:[\w.-]+|\[[a-f0-9:]+\])$/i.test(url.hostname)) continue;
    connections.add(`${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`);
  }
  return [
    "default-src 'self'", "base-uri 'none'", "object-src 'none'", "form-action 'self'",
    "frame-ancestors 'self'", "frame-src 'self' blob:", "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com data:", "img-src 'self' data: blob:",
    "media-src 'self' blob:", `connect-src ${[...connections].join(" ")}`,
  ].join("; ");
}

export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("*", logger((message, ...rest) => console.log(redactRequestSecrets(message), ...rest)));
  app.use("*", requestId());
  app.use("*", collectHttpMetrics);
  app.use("*", secureHeaders());
  app.use("*", async (c, next) => {
    await next();
    if (process.env.NODE_ENV === "production" &&
        c.res.headers.get("Content-Type")?.startsWith("text/html") &&
        !c.res.headers.has("Content-Security-Policy")) {
      c.header("Content-Security-Policy", htmlContentSecurityPolicy(c.req.url));
    }
  });
  app.use("/api/*", guardUpdateMaintenance);
  app.use(
    "/api/*",
    async (c, next) => {
      const path = c.req.path.replace(/\/$/, "");
      // The uploader authenticates first and enforces a byte limit while writing.
      // bodyLimit would buffer the entire stream for chunked requests.
      if (c.req.method === "POST" && path === "/api/update-center/system/upload") return next();
      let maxSize = MAX_API_BODY_BYTES;
      if (path === "/api/update-center/system/jobs") maxSize = 4096;
      if (isHosted() && path.startsWith("/api/auth/") && path !== "/api/auth/me") maxSize = 16 * 1024;
      if (isHosted() && (path === "/api/ai-studio/preview" || path.startsWith("/api/hosted/"))) maxSize = 32 * 1024;
      if (path.startsWith("/api/security-guidance/") || path.startsWith("/api/security-defects/") || path === "/api/quality/security-policy") maxSize = 4096;
      if (path === "/api/quality/security-reports" || path === "/api/quality/security-sboms") maxSize = 4 * 1024 * 1024 + 4096;
      if (path === "/api/navbar/resources") maxSize = 16 * 1024;
      if (c.req.method === "POST" && path === "/api/device-lab/apps") maxSize = 256 * 1024 * 1024;
      if (/^\/api\/addons(?:\/|$)/.test(path)) maxSize = MAX_ADDON_BYTES;
      return bodyLimit({
        maxSize,
        onError: (context) => context.json({ error: "Request body is too large." }, 413),
      })(c, next);
    },
  );
  app.use(
    "/api/*",
    cors({
      origin: (origin) => {
        if (!isHosted() && origin?.startsWith("chrome-extension://")) return origin;

        if (process.env.NODE_ENV === "production") {
          const allowed = process.env.PUBLIC_APP_URL;
          if (origin && allowed && origin === allowed) return origin;
          if (!origin) return origin;
          return allowed ?? "";
        }

        if (origin === "http://localhost:5173") return origin;
        return "http://localhost:5173";
      },
      allowMethods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-Dashboard-Password"],
      credentials: true,
    }),
  );

  app.use("/api/*", hostedPolicy);
  app.get("/api/hosted/usage", requireAuth, async c => {
    if (!isHosted()) return c.notFound();
    const id = c.get("workspaceId");
    return c.json({ managedLocationId: hostedRunnerLocationId(id), ...await hostedRunUsage(id) });
  });
  app.route("/api/hosted", hostedPilotRoutes);
  // The navbar's POST is a batch read and should not generate mutation events.
  app.route("/api/navbar", navbarRoutes);
  // Add-ons record the specific action and version in the mutation transaction.
  app.route("/api/addons", addonRoutes);
  app.use("/api/*", auditMutations);
  app.route("/api/auth", authRoutes);
  app.route("/api/auth/google", googleAuthRoutes);
  app.route("/api/auth/sso", ssoRoutes);
  app.route("/api/projects", projectRoutes);
  app.route("/api/flows", flowRoutes);
  app.route("/api/runs", runRoutes);
  app.route("/api/runs", runInspectorRoutes);
  app.route("/api/suites", suiteRoutes);
  app.route("/api/healing", healingRoutes);
  app.route("/api/stats", statsRoutes);
  app.route("/api/connectors/mobile", deviceConnectorRoutes);
  app.route("/api/connectors/studio", deviceStudioConnectorRoutes);
  app.route("/api/connectors/data-lifecycle", managedDataConnectorRoutes);
  app.route("/api/connectors/jobs", runObservationConnectorRoutes);
  app.route("/api/connectors", connectorRoutes);
  app.route("/api/device-lab/studio", deviceStudioRoutes);
  app.route("/api/device-lab", deviceLabRoutes);
  app.route("/api/data-lifecycle", managedDataRoutes);
  app.route("/api/impact", impactRoutes);
  app.route("/api/investigations", investigationLabRoutes);
  app.route("/api/runner-lab", runnerLabRoutes);
  app.route("/api/testing-services/receive", testingServicesReceiverRoutes);
  app.route("/api/testing-services", testingServicesRoutes);
  app.route("/api/team-lab", teamLabRoutes);
  app.route("/api/governance", governanceRoutes);
  app.route("/api/update-center", updateCenterRoutes);
  app.route("/api/team-studio", teamRoutes);
  app.route("/api/briefs", briefRoutes);
  app.route("/api/case-library", caseLibraryRoutes);
  app.route("/api/ai-studio", aiStudioRoutes);
  app.route("/api/automation-studio", automationStudioRoutes);
  app.route("/api/locations", locationRoutes);
  app.route("/api/test-cases", testCaseRoutes);
  app.route("/api/schedules", scheduleRoutes);
  app.route("/api/import", importRoutes);
  app.route("/api/reports", reportRoutes);
  app.route("/api/automation", automationRoutes);
  app.route("/api/browser-cloud", browserCloudRoutes);
  app.route("/api/quality-lab", qualityLabRoutes);
  app.route("/api/quality/security-schedules", securityScanScheduleRoutes);
  app.route("/api/quality/security-sboms", securitySbomRoutes);
  app.route("/api/security-advisories", securityAdvisoryRoutes);
  app.route("/api/platform-ops", platformOpsRoutes);
  app.route("/api/data-streams", dataStreamRoutes);
  app.route("/api/platform-workbench", platformWorkbenchRoutes);
  app.route("/api/integrations", integrationRoutes);
  app.route("/api/github-app", githubAppRoutes);
  app.route("/api/sync", syncRoutes);
  app.route("/api/qase", qaseRoutes);
  app.route("/api/ai", aiSettingsRoutes);
  app.route("/api/defects", defectRoutes);
  app.route("/api/definitions", definitionRoutes);
  app.route("/api/device-profiles", deviceProfileRoutes);
  app.route("/api/releases", releaseRoutes);
  app.route("/api/test-plans", testPlanRoutes);
  app.route("/api/requirements", requirementRoutes);
  app.route("/api/onboarding", onboardingRoutes);
  app.route("/api/public", publicRoutes);
  app.route("/api/security-defects", securityDefectRoutes);
  app.route("/api/security-guidance", securityGuidanceRoutes);
  app.route("/api/quality", qualityRoutes);
  app.route("/api/quality", qualityLibraryRoutes);
  app.route("/api/quality", qualityAdminRoutes);
  app.route("/api/scim/v2", scimRoutes);
  app.route("/api/workspaces", workspaceRoutes);
  app.route("/api", ownershipRoutes);
  app.route("/api/environments", environmentRoutes);
  app.route("/api/flows", flowGenerationRoutes);
  app.route("/api/flows", assertionRoutes);
  app.route("/api", openapiRoutes);

  app.get("/healthz", (c) => c.json({ ok: true, uptime: process.uptime() }));
  app.get("/readyz", async (c) => {
    const state = await readiness();
    return c.json(isHosted() ? { ready: state.ready } : state, state.ready ? 200 : 503);
  });
  app.get("/metrics", async (c) => {
    const requiredToken = process.env.METRICS_TOKEN;
    if (isHosted() && !requiredToken) return c.notFound();
    if (requiredToken && c.req.header("authorization") !== `Bearer ${requiredToken}`) {
      return c.text("Unauthorized", 401);
    }
    return c.text(await prometheusMetrics(), 200, { "Content-Type": "text/plain; version=0.0.4" });
  });

  if (process.env.NODE_ENV === "production") {
    app.all("/api/*", (c) => c.notFound());
    app.get(
      "*",
      async (c, next) => {
        await next();
        // Decide after serving the file so a missing chunk is never immutable.
        if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
          c.header("Cache-Control", "no-store");
        } else if (c.res.ok && /^\/assets\/.+-[\w-]{8,}\.[\w.]+$/.test(c.req.path)) {
          c.header("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
      serveStatic({ root: "./dist" }),
      async (c, next) => {
        // A stale dynamic import must get a real 404, even with Accept: */*.
        const path = c.req.path;
        const destination = c.req.header("Sec-Fetch-Dest") ?? "";
        const resource = /^(script|style|image|font|worker|sharedworker|serviceworker|manifest)$/.test(destination);
        if (/^\/assets(?:\/|$)/.test(path) || getMimeType(path) || resource) return c.notFound();
        await next();
      },
      serveStatic({ path: "./dist/index.html" }),
    );
  }

  app.notFound((c) => c.json({ error: "Not found" }, 404, { "Cache-Control": "no-store" }));
  app.onError((error, c) => {
    // SQLite reports trigger aborts as constraint errors without the trigger text.
    const dbError = error as { code?: string; meta?: { modelName?: string; constraint?: string | null } };
    if (dbError.code === "P2003" && dbError.meta?.constraint === null &&
        ["TestCase", "Artifact"].includes(dbError.meta.modelName ?? "")) {
      return c.json({ error: "Unable to save. Check workspace quotas and linked records." }, 409);
    }
    if (/Workspace (case|artifact) quota reached/.test(error.message)) {
      return c.json({ error: "Workspace quota reached. Review usage in Administration." }, 409);
    }
    if (error instanceof HTTPException) {
      if (error.res) return error.res;
      return c.json({ error: error.message }, error.status);
    }
    if (error instanceof SyntaxError) {
      return c.json({ error: "Request body must contain valid JSON." }, 400);
    }
    console.error("[server] Unhandled request error:", error);
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}

export const app = createApp();
