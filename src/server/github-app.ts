import { completeRunErrors } from "./failure-clusters";
import { createHash, createHmac, randomBytes, sign, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { prisma } from "./db";
import { getAuthSecret } from "./config";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import { isPublicAddress } from "./outbound-http";
import type { EventPayload } from "./events/emitter";
import type { QualityVerdict } from "./quality-verdict";

export type GitHubRepository = { id: number; full_name: string };
export type GitHubMapping = {
  id: string;
  repositoryId: number;
  repoSlug: string;
  suiteId: string;
  previewUrlTemplate: string;
  browser: "chromium" | "firefox" | "webkit";
  impactEnabled?: boolean;
};
export type GitHubAppConnection = {
  installationId?: number;
  account?: string;
  repositories: GitHubRepository[];
  mappings: GitHubMapping[];
  nonce?: string;
  verifier?: string;
};

export function githubAppConfigured(): boolean {
  return ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_WEBHOOK_SECRET", "PUBLIC_APP_URL"].every((key) => Boolean(process.env[key]));
}

export function encodeGitHubConnection(config: GitHubAppConnection): string {
  return `encrypted:v1:${encryptSecret(JSON.stringify(config))}`;
}

export function decodeGitHubConnection(config: string): GitHubAppConnection {
  if (!config.startsWith("encrypted:v1:")) throw new Error("Invalid GitHub App connection");
  return JSON.parse(decryptSecret(config.slice("encrypted:v1:".length))) as GitHubAppConnection;
}

type SetupState = { integrationId: string; workspaceId: string; userId: string; nonce: string; installationId?: number; expiresAt: number };
export function signGitHubSetupState(value: Omit<SetupState, "expiresAt">): string {
  const payload = Buffer.from(JSON.stringify({ ...value, expiresAt: Date.now() + 10 * 60_000 })).toString("base64url");
  return `${payload}.${createHmac("sha256", getAuthSecret()).update(`github-app:${payload}`).digest("base64url")}`;
}

export function verifyGitHubSetupState(state: string): SetupState {
  const [payload, signature, extra] = state.split(".");
  if (!payload || !signature || extra) throw new Error("Invalid GitHub setup state");
  const expected = createHmac("sha256", getAuthSecret()).update(`github-app:${payload}`).digest();
  const supplied = Buffer.from(signature, "base64url");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw new Error("Invalid GitHub setup state");
  const value = JSON.parse(Buffer.from(payload, "base64url").toString()) as SetupState;
  if (!value.integrationId || !value.userId || !value.workspaceId || !value.nonce || value.expiresAt < Date.now()) throw new Error("Expired GitHub setup state");
  return value;
}

export function verifyGitHubSignature(body: string, signature: string | undefined): boolean {
  const secret = process.env.GITHUB_APP_WEBHOOK_SECRET;
  if (!secret || !signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"));
}

export function createGitHubPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export async function githubRequest<T>(path: string, token: string, method = "GET", body?: unknown): Promise<T> {
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Invalid GitHub API path");
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2026-03-10", "User-Agent": "testimprint-github-app", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`GitHub API request failed (${response.status})`);
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export async function githubInstallationToken(installationId: number): Promise<string> {
  if (!Number.isSafeInteger(installationId) || installationId <= 0) throw new Error("Invalid installation ID");
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iat: now - 60, exp: now + 540, iss: process.env.GITHUB_APP_CLIENT_ID || process.env.GITHUB_APP_ID })).toString("base64url");
  const input = `${header}.${payload}`;
  const key = (process.env.GITHUB_APP_PRIVATE_KEY || "").replaceAll("\\n", "\n");
  const jwt = `${input}.${sign("RSA-SHA256", Buffer.from(input), key).toString("base64url")}`;
  const result = await githubRequest<{ token: string }>(`/app/installations/${installationId}/access_tokens`, jwt, "POST", {});
  return result.token;
}

export function renderGitHubPreviewUrl(template: string, prNumber: number, sha: string): URL {
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0 || !/^[a-f0-9]{40,64}$/i.test(sha)) throw new Error("Invalid pull request metadata");
  if (/\{(?!pr\}|sha\})/.test(template)) throw new Error("Preview URL supports only {pr} and {sha}");
  const url = new URL(template.replaceAll("{pr}", String(prNumber)).replaceAll("{sha}", sha));
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Preview URL must be HTTPS without credentials or a fragment");
  if (url.port && url.port !== "443") throw new Error("Preview URL must use port 443");
  return url;
}

export async function validateGitHubPreviewUrl(url: URL): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error("Preview URL must resolve to public addresses");
}

/** Installation Checks are updated outside notification filtering, including pending reviews/retries. */
export async function completeGitHubAppCheck(integration: { id: string; config: string }, payload: EventPayload): Promise<void> {
  if (payload.event !== "run.completed") return;
  let verdict = payload.data.run.qualityVerdict;
  const root = await prisma.run.findUnique({ where: { id: verdict?.rootRunId || payload.data.run.id }, select: { id: true, workspaceId: true, parameters: true, commitSha: true, repoSlug: true } });
  if (!root) return;
  let metadata: { integrationId?: string; installationId?: number; repoSlug?: string; checkRunId?: number };
  try { metadata = JSON.parse(root.parameters).githubApp || {}; } catch { return; }
  if (metadata.integrationId !== integration.id || !metadata.checkRunId || !metadata.installationId || !metadata.repoSlug) return;
  const config = decodeGitHubConnection(integration.config);
  if (config.installationId !== metadata.installationId) return;
  const started = Date.now();
  try {
    const token = await githubInstallationToken(metadata.installationId);
    const { getQualityVerdict } = await import("./quality-verdict");
    verdict = await getQualityVerdict(root.workspaceId, root.id) || verdict;
    const body = (decision: QualityVerdict | undefined) => {
      const terminal = decision ? decision.terminal : !["pending", "running", "preparing"].includes(payload.data.run.status);
      const passed = decision ? decision.status === "passed" : payload.data.run.status === "passed";
      return {
        status: terminal ? "completed" : "in_progress",
        ...(terminal ? { conclusion: passed ? "success" : "failure", completed_at: new Date().toISOString() } : {}),
        details_url: `${process.env.PUBLIC_APP_URL}/dashboard/runs/${decision?.effectiveRunId || payload.data.run.id}`,
        output: { title: terminal ? (passed ? "Quality gate passed" : "Quality gate failed") : "Quality gate pending", summary: decision?.reasons.map((reason) => reason.replaceAll("_", " ")).join("\n") || `${payload.data.flow.name}: ${payload.data.run.status}` },
      };
    };
    const path = `/repos/${metadata.repoSlug}/check-runs/${metadata.checkRunId}`;
    await githubRequest(path, token, "PATCH", body(verdict));
    // A retry/review can finish while GitHub accepts the request; never leave a stale pending result.
    const latest = await getQualityVerdict(root.workspaceId, root.id);
    if (latest && JSON.stringify(latest) !== JSON.stringify(verdict)) await githubRequest(path, token, "PATCH", body(latest));
    await prisma.integration.update({ where: { id: integration.id }, data: { lastDeliveryAt: new Date(), lastDeliveryStatus: "ok" } });
    await prisma.integrationDelivery.create({ data: { integrationId: integration.id, event: "run.completed", statusCode: 200, durationMs: Date.now() - started } });
  } catch (error) {
    await prisma.integration.update({ where: { id: integration.id }, data: { lastDeliveryAt: new Date(), lastDeliveryStatus: "failed" } });
    await prisma.integrationDelivery.create({ data: { integrationId: integration.id, event: "run.completed", errorMessage: error instanceof Error ? error.message : "GitHub Check update failed", durationMs: Date.now() - started } });
    throw error;
  }
}

/** Fail interrupted setup closed and reconcile orphan checks; at most 20 held runs per tick. */
export async function recoverGitHubDispatches(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 5 * 60_000);
    const stale = await prisma.githubWebhookDelivery.findMany({
      where: { status: { in: ["processing", "recovering"] }, updatedAt: { lt: cutoff } },
      orderBy: { createdAt: "asc" }, take: 10,
    });
    let remaining = 20;
    for (const delivery of stale) {
      if (remaining <= 0) break;
      const claim = await prisma.githubWebhookDelivery.updateMany({ where: { id: delivery.id, status: delivery.status, updatedAt: delivery.updatedAt }, data: { status: "recovering", updatedAt: new Date() } });
      if (!claim.count) continue;
      const marker = `"githubDeliveryId":"${delivery.id}"`;
      const runs = await prisma.run.findMany({ where: { parameters: { contains: marker, not: { contains: '"githubDispatchRecovered":true' } }, status: { in: ["preparing", "error"] } }, orderBy: { createdAt: "asc" }, take: remaining + 1 });
      let failed = false;
      const batch = runs.slice(0, remaining);
      remaining -= batch.length;
      for (const run of batch) {
        try {
          const parameters = JSON.parse(run.parameters) as Record<string, any>;
          const metadata = parameters.githubApp as { integrationId: string; installationId: number; repoSlug: string; checkRunId?: number } | undefined;
          if (parameters.githubDeliveryId !== delivery.id || !metadata) {
            await prisma.run.update({ where: { id: run.id }, data: { parameters: JSON.stringify({ ...parameters, githubDispatchRecovered: true }) } });
            continue;
          }
          await completeRunErrors(prisma, { where: { id: run.id, status: "preparing" }, data: { status: "error", finishedAt: new Date(), qualityFinalizedAt: new Date() } });
          const integration = await prisma.integration.findFirst({ where: { id: metadata.integrationId, workspaceId: run.workspaceId, type: "github-app" } });
          if (!integration) {
            await prisma.run.update({ where: { id: run.id }, data: { parameters: JSON.stringify({ ...parameters, githubDispatchRecovered: true }) } });
            continue;
          }
          const config = decodeGitHubConnection(integration.config);
          if (config.installationId !== metadata.installationId || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(metadata.repoSlug)) {
            await prisma.run.update({ where: { id: run.id }, data: { parameters: JSON.stringify({ ...parameters, githubDispatchRecovered: true }) } });
            continue;
          }
          const token = await githubInstallationToken(metadata.installationId);
          if (!metadata.checkRunId && run.commitSha) {
            // GitHub may have accepted POST immediately before the process died, before we saved its ID.
            for (let page = 1; page <= 5; page++) {
              const result = await githubRequest<{ check_runs: Array<{ id: number; external_id?: string }> }>(`/repos/${metadata.repoSlug}/commits/${run.commitSha}/check-runs?per_page=100&page=${page}`, token);
              metadata.checkRunId = result.check_runs.find((check) => check.external_id === run.id)?.id;
              if (metadata.checkRunId || result.check_runs.length < 100) break;
            }
            if (metadata.checkRunId) await prisma.run.update({ where: { id: run.id }, data: { parameters: JSON.stringify({ ...parameters, githubApp: metadata }) } });
          }
          if (metadata.checkRunId) await githubRequest(`/repos/${metadata.repoSlug}/check-runs/${metadata.checkRunId}`, token, "PATCH", {
            status: "completed", conclusion: "failure", completed_at: new Date().toISOString(),
            output: { title: "Check preparation interrupted", summary: "TestImprint recovered an interrupted dispatch. Run the suite again to obtain a new quality result." },
          });
          // Completed rows are excluded from the next recovery batch while retaining provenance.
          await prisma.run.update({ where: { id: run.id }, data: { parameters: JSON.stringify({ ...parameters, githubApp: metadata, githubDispatchRecovered: true }) } });
        } catch (error) {
          failed = true;
          console.warn("[github-app] dispatch recovery deferred:", error instanceof Error ? error.message : "unknown error");
        }
      }
      const unfinished = await prisma.run.count({ where: { parameters: { contains: marker, not: { contains: '"githubDispatchRecovered":true' } }, status: { in: ["preparing", "error"] } } });
      await prisma.githubWebhookDelivery.update({ where: { id: delivery.id }, data: {
        status: failed || unfinished > 0 ? "processing" : "failed",
        error: "Dispatch interrupted; held runs failed closed. Existing dispatched runs were preserved.",
        ...(!failed && unfinished === 0 ? { completedAt: new Date() } : {}),
      } });
    }
  } catch (error) {
    console.warn("[github-app] recovery unavailable:", error instanceof Error ? error.message : "unknown error");
  }
}
