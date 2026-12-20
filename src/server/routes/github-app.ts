import { completeRunErrors } from "../failure-clusters";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { memberAccess, requireWorkspacePermission } from "../authorization";
import { readJsonObject } from "../validation";
import { launchSuiteRuns } from "../suite-runner";
import { launchRunWorker } from "../run-launcher";
import { fetchPullRequestChangedFiles, selectImpactedFlows, type ChangedFiles } from "../change-impact";
import {
  createGitHubPkce, decodeGitHubConnection, encodeGitHubConnection,
  githubAppConfigured, githubInstallationToken, githubRequest, renderGitHubPreviewUrl,
  signGitHubSetupState, validateGitHubPreviewUrl, verifyGitHubSetupState, verifyGitHubSignature,
  type GitHubAppConnection, type GitHubMapping, type GitHubRepository,
} from "../github-app";

export const githubAppRoutes = new Hono<AppEnv>();
const manage = requireWorkspacePermission("integrations:manage");
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

githubAppRoutes.get("/", requireAuth, manage, async (c) => {
  const connections = await prisma.integration.findMany({ where: { workspaceId: c.get("workspaceId"), type: "github-app" } });
  return c.json({ configured: githubAppConfigured(), connections: connections.map((item) => {
    const config = decodeGitHubConnection(item.config);
    return { id: item.id, name: item.name, enabled: item.enabled, connected: Boolean(config.installationId), account: config.account, repositories: config.repositories, mappings: config.mappings, lastDeliveryStatus: item.lastDeliveryStatus };
  }) });
});

githubAppRoutes.post("/install", requireAuth, manage, async (c) => {
  if (!githubAppConfigured()) return c.json({ error: "GitHub App is not configured on this server." }, 503);
  const nonce = randomBytes(24).toString("hex");
  const pkce = createGitHubPkce();
  const integration = await prisma.integration.create({ data: {
    name: "GitHub App", type: "github-app", url: "https://github.com", secret: "", events: "[]", enabled: true,
    userId: c.get("userId"), workspaceId: c.get("workspaceId"),
    config: encodeGitHubConnection({ repositories: [], mappings: [], nonce, verifier: pkce.verifier }),
  } });
  const state = signGitHubSetupState({ integrationId: integration.id, workspaceId: integration.workspaceId, userId: integration.userId, nonce });
  const url = new URL(`https://github.com/apps/${encodeURIComponent(process.env.GITHUB_APP_SLUG!)}/installations/new`);
  url.searchParams.set("state", state);
  return c.json({ url: url.toString() });
});

githubAppRoutes.get("/setup", requireAuth, manage, async (c) => {
  try {
    const state = verifyGitHubSetupState(c.req.query("state") || "");
    if (state.userId !== c.get("userId") || state.workspaceId !== c.get("workspaceId")) return c.json({ error: "GitHub setup session does not match this workspace." }, 403);
    const installationId = Number(c.req.query("installation_id"));
    if (!Number.isSafeInteger(installationId) || installationId <= 0) return c.json({ error: "Invalid GitHub installation." }, 400);
    const integration = await prisma.integration.findFirst({ where: { id: state.integrationId, workspaceId: state.workspaceId, type: "github-app" } });
    if (!integration) return c.notFound();
    const connection = decodeGitHubConnection(integration.config);
    if (connection.nonce !== state.nonce || !connection.verifier) return c.json({ error: "GitHub setup has expired or was already used." }, 400);
    const pkce = await import("node:crypto");
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", process.env.GITHUB_APP_CLIENT_ID!);
    url.searchParams.set("redirect_uri", `${process.env.PUBLIC_APP_URL}/api/github-app/callback`);
    url.searchParams.set("state", signGitHubSetupState({ ...state, installationId }));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("code_challenge", pkce.createHash("sha256").update(connection.verifier).digest("base64url"));
    return c.redirect(url.toString());
  } catch { return c.json({ error: "Invalid or expired GitHub setup session." }, 400); }
});

githubAppRoutes.get("/callback", requireAuth, manage, async (c) => {
  try {
    const state = verifyGitHubSetupState(c.req.query("state") || "");
    if (state.userId !== c.get("userId") || state.workspaceId !== c.get("workspaceId")) return c.json({ error: "GitHub setup session does not match this workspace." }, 403);
    const integration = await prisma.integration.findFirst({ where: { id: state.integrationId, workspaceId: state.workspaceId, type: "github-app" } });
    if (!integration || !state.installationId) return c.json({ error: "Invalid GitHub setup session." }, 400);
    const config = decodeGitHubConnection(integration.config);
    if (config.nonce !== state.nonce || !config.verifier || !c.req.query("code")) return c.json({ error: "GitHub setup has expired or was already used." }, 400);
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: process.env.GITHUB_APP_CLIENT_ID, client_secret: process.env.GITHUB_APP_CLIENT_SECRET, code: c.req.query("code"), code_verifier: config.verifier, redirect_uri: `${process.env.PUBLIC_APP_URL}/api/github-app/callback` }),
      signal: AbortSignal.timeout(10_000), redirect: "error",
    });
    const oauth = await response.json() as { access_token?: string };
    if (!response.ok || !oauth.access_token) return c.json({ error: "GitHub authorization failed." }, 400);
    // Never trust the installation_id from the setup URL. Confirm ownership with the user token.
    let installation: { id: number; account: { login: string } } | undefined;
    for (let page = 1; page <= 20; page++) {
      const result = await githubRequest<{ installations: Array<{ id: number; account: { login: string } }> }>(`/user/installations?per_page=100&page=${page}`, oauth.access_token);
      installation = result.installations.find((item) => item.id === state.installationId);
      if (installation || result.installations.length < 100) break;
    }
    if (!installation) return c.json({ error: "This installation is not accessible to your GitHub account." }, 403);
    const repositories: GitHubRepository[] = [];
    for (let page = 1; page <= 20; page++) {
      const result = await githubRequest<{ repositories: GitHubRepository[] }>(`/user/installations/${installation.id}/repositories?per_page=100&page=${page}`, oauth.access_token);
      repositories.push(...result.repositories.map(({ id, full_name }) => ({ id, full_name })));
      if (result.repositories.length < 100) break;
    }
    const updated = await prisma.integration.updateMany({ where: { id: integration.id, config: integration.config }, data: {
      name: `GitHub · ${installation.account.login}`,
      config: encodeGitHubConnection({ installationId: installation.id, account: installation.account.login, repositories, mappings: [] }),
    } });
    if (!updated.count) return c.json({ error: "GitHub setup was already completed." }, 409);
    return c.redirect(`${process.env.PUBLIC_APP_URL}/dashboard/settings?github=connected`);
  } catch { return c.json({ error: "GitHub authorization failed. Start the installation again." }, 400); }
});

githubAppRoutes.put("/:id/mappings", requireAuth, manage, requireWorkspacePermission("runs:execute"), async (c) => {
  const integration = await prisma.integration.findFirst({ where: { id: c.req.param("id"), workspaceId: c.get("workspaceId"), type: "github-app" } });
  if (!integration) return c.notFound();
  const config = decodeGitHubConnection(integration.config);
  if (!config.installationId) return c.json({ error: "Complete GitHub installation first." }, 400);
  const body = await readJsonObject(c);
  if (!Array.isArray(body.mappings) || body.mappings.length > 20) return c.json({ error: "Provide up to 20 repository mappings." }, 400);
  const mappings: GitHubMapping[] = [];
  const token = await githubInstallationToken(config.installationId);
  for (const item of body.mappings) {
    if (!item || typeof item !== "object") return c.json({ error: "Invalid mapping." }, 400);
    const v = item as Record<string, unknown>;
    const repo = config.repositories.find((repo) => repo.id === v.repositoryId);
    if (!repo || !repoPattern.test(repo.full_name) || typeof v.suiteId !== "string" || typeof v.previewUrlTemplate !== "string" || !["chromium", "firefox", "webkit"].includes(String(v.browser))) return c.json({ error: "Choose an authorized repository, suite, browser, and HTTPS preview URL." }, 400);
    const suite = await prisma.suite.findFirst({ where: { id: v.suiteId, workspaceId: integration.workspaceId }, select: { id: true } });
    if (!suite) return c.json({ error: "Suite not found in this workspace." }, 400);
    // Recheck installation access because repositories may have been removed since authorization.
    const current = await githubRequest<{ id: number }>(`/repos/${repo.full_name}`, token);
    if (current.id !== repo.id) return c.json({ error: "Repository access has changed. Reinstall the App." }, 400);
    try { await validateGitHubPreviewUrl(renderGitHubPreviewUrl(v.previewUrlTemplate, 1, "a".repeat(40))); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : "Invalid preview URL." }, 400); }
    mappings.push({ id: typeof v.id === "string" && /^[a-f0-9]{24}$/.test(v.id) ? v.id : randomBytes(12).toString("hex"), repositoryId: repo.id, repoSlug: repo.full_name, suiteId: suite.id, previewUrlTemplate: v.previewUrlTemplate, browser: v.browser as GitHubMapping["browser"], impactEnabled: v.impactEnabled === true });
  }
  if (new Set(mappings.map((item) => `${item.repositoryId}:${item.suiteId}:${item.browser}`)).size !== mappings.length) return c.json({ error: "Each repository, suite, and browser combination must be unique." }, 400);
  await prisma.integration.update({ where: { id: integration.id }, data: {
    userId: c.get("userId"), config: encodeGitHubConnection({ ...config, mappings }),
  } });
  return c.json({ mappings });
});

type PullRequestPayload = {
  action?: string; installation?: { id: number }; repository?: { id: number; full_name: string };
  pull_request?: { number: number; draft?: boolean; state: string; head: { sha: string; ref: string; repo: { id: number } | null } };
};

/** Public endpoint: raw body is authenticated before parsing or touching the database. */
githubAppRoutes.post("/webhook", async (c) => {
  const raw = await c.req.text();
  if (Buffer.byteLength(raw) > 2_000_000) return c.json({ error: "Webhook payload too large." }, 413);
  if (!verifyGitHubSignature(raw, c.req.header("x-hub-signature-256"))) return c.json({ error: "Invalid webhook signature." }, 401);
  const deliveryId = c.req.header("x-github-delivery") || "";
  const event = c.req.header("x-github-event") || "";
  if (!/^[A-Za-z0-9-]{1,100}$/.test(deliveryId)) return c.json({ error: "Missing delivery ID." }, 400);
  let payload: PullRequestPayload;
  try { payload = JSON.parse(raw) as PullRequestPayload; } catch { return c.json({ error: "Invalid JSON." }, 400); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return c.json({ error: "Webhook payload must be a JSON object." }, 400);
  try { await prisma.githubWebhookDelivery.create({ data: { id: deliveryId, event } }); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") return c.json({ duplicate: true });
    throw error;
  }
  try {
    const runs = await dispatchPullRequest(payload, event, deliveryId);
    await prisma.githubWebhookDelivery.update({ where: { id: deliveryId }, data: { status: "completed", completedAt: new Date() } });
    return c.json({ accepted: true, runs });
  } catch (error) {
    const message = error instanceof Error ? error.message : "GitHub dispatch failed";
    await prisma.githubWebhookDelivery.update({ where: { id: deliveryId }, data: { status: "failed", completedAt: new Date(), error: message } });
    // A partial dispatch is never repeated automatically: duplicate deliveries cannot create duplicate runs.
    return c.json({ error: "GitHub dispatch failed. Review the integration log and rerun the suite manually." }, 502);
  }
});

async function dispatchPullRequest(payload: PullRequestPayload, event: string, deliveryId: string): Promise<string[]> {
  const pr = payload.pull_request;
  const repo = payload.repository;
  if (event !== "pull_request" || !["opened", "reopened", "synchronize", "ready_for_review"].includes(payload.action || "") || !pr || pr.state !== "open" || pr.draft || !repo || !payload.installation || pr.head.repo?.id !== repo.id || !repoPattern.test(repo.full_name)) return [];
  const integrations = await prisma.integration.findMany({ where: { type: "github-app", enabled: true } });
  const created: string[] = [];
  for (const integration of integrations) {
    const config: GitHubAppConnection = decodeGitHubConnection(integration.config);
    if (config.installationId !== payload.installation.id) continue;
    // A signed event must not launch runs for a removed or restricted member.
    const member = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: integration.workspaceId, userId: integration.userId } },
      select: { role: true, permissionOverrides: true },
    });
    if (!member) continue;
    const { permissions } = memberAccess(member);
    if (!permissions.includes("integrations:manage") || !permissions.includes("runs:execute")) continue;
    let changedFiles: ChangedFiles | undefined;
    for (const mapping of config.mappings.filter((item) => item.repositoryId === repo.id && item.repoSlug.toLowerCase() === repo.full_name.toLowerCase())) {
      const url = renderGitHubPreviewUrl(mapping.previewUrlTemplate, pr.number, pr.head.sha);
      await validateGitHubPreviewUrl(url);
      const token = await githubInstallationToken(config.installationId);
      if (mapping.impactEnabled && !changedFiles) changedFiles = await fetchPullRequestChangedFiles(repo.full_name, pr.number, pr.head.sha, token);
      const selection = mapping.impactEnabled ? await selectImpactedFlows(prisma, { workspaceId: integration.workspaceId, suiteId: mapping.suiteId, ...changedFiles! }) : undefined;
      const result = await launchSuiteRuns({ suiteId: mapping.suiteId, userId: integration.userId, workspaceId: integration.workspaceId, targetUrl: url.toString(), environment: `pr-${pr.number}`, browser: mapping.browser, triggerSource: "manual", commitSha: pr.head.sha, repoSlug: repo.full_name, deferLaunch: true, ...(selection ? { selectedFlowIds: selection.selectedFlowIds, selectionMetadata: { ...selection, commitSha: pr.head.sha, repository: repo.full_name, pullRequest: pr.number } } : {}),
        executionConfig: { browsers: [mapping.browser], environmentIds: [], maxRuns: 20, parameters: { branch: pr.head.ref, githubDeliveryId: deliveryId, githubApp: { integrationId: integration.id, installationId: config.installationId, repoSlug: repo.full_name } } },
      });
      try {
        for (const run of result.runs) {
          const stored = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { flow: { select: { name: true } } } });
          const check = await githubRequest<{ id: number }>(`/repos/${repo.full_name}/check-runs`, token, "POST", {
            name: `TestImprint · ${stored.flow.name} · ${stored.matrixKey}`, head_sha: pr.head.sha, external_id: run.id, status: "queued", details_url: `${process.env.PUBLIC_APP_URL}/dashboard/runs/${run.id}`,
          });
          await prisma.run.update({ where: { id: run.id }, data: { parameters: JSON.stringify({ ...JSON.parse(stored.parameters), githubApp: { integrationId: integration.id, installationId: config.installationId, repoSlug: repo.full_name, checkRunId: check.id } }) } });
          const heartbeat = await prisma.githubWebhookDelivery.updateMany({ where: { id: deliveryId, status: "processing" }, data: { updatedAt: new Date() } });
          if (!heartbeat.count) throw new Error("GitHub dispatch was recovered by another worker");
          created.push(run.id);
        }
        await prisma.run.updateMany({ where: { id: { in: result.runs.map((run) => run.id) }, status: "preparing" }, data: { status: "pending" } });
        for (const run of result.runs) launchRunWorker(run.id);
      } catch (error) {
        await completeRunErrors(prisma, { where: { id: { in: result.runs.map((run) => run.id) }, status: "preparing" }, data: { status: "error", finishedAt: new Date(), qualityFinalizedAt: new Date() } });
        const { emitRunCompleted } = await import("../events/hooks");
        await Promise.all(result.runs.map((run) => emitRunCompleted(run.id)));
        await prisma.integrationDelivery.create({ data: { integrationId: integration.id, event: "pull_request", errorMessage: error instanceof Error ? error.message : "GitHub dispatch failed" } });
        throw error;
      }
    }
  }
  return created;
}
