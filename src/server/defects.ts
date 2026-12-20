import { randomUUID } from "node:crypto";
import type { DefectConnection, DefectLink, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import { decryptSecret, encryptSecret, maskSecrets } from "./secret-crypto";
import { defectProvider, DefectProviderError, validateDefectConfig, type RemoteIssue } from "./defect-providers";
import type { DefectProvider } from "../lib/defects/types";
import { safeJson } from "./quality-intelligence";

export class DefectError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 | 502 = 400) { super(message); }
}
const publicConnection = (connection: DefectConnection) => ({ id: connection.id, name: connection.name, provider: connection.provider, enabled: connection.enabled, config: JSON.parse(connection.config), hasToken: Boolean(connection.encryptedToken) });
const connectionSelect = { id: true, name: true, provider: true, enabled: true } as const;
const operationData = { operationToken: null, operationExpiresAt: null } as const;
const publicLink = <T extends DefectLink>(link: T) => {
  const { operationToken: _token, operationExpiresAt: _expires, ...value } = link;
  return value;
};
const safeError = (error: unknown) => error instanceof DefectProviderError || error instanceof DefectError ? error.message : "Tracker request could not be completed. Check the connection and try refreshing.";

export function createDefectService(db: PrismaClient = prisma, transport: typeof fetch = (...args) => globalThis.fetch(...args)) {
  async function connection(workspaceId: string, id: string, enabled = true) {
    const found = await db.defectConnection.findFirst({ where: { id, workspaceId } });
    if (!found) throw new DefectError("Defect connection not found.", 404);
    if (enabled && !found.enabled) throw new DefectError("Enable this defect connection first.", 409);
    return found;
  }
  async function cluster(workspaceId: string, id: string) {
    const found = await db.failureCluster.findFirst({ where: { id, workspaceId }, include: { runs: { orderBy: { createdAt: "desc" }, take: 1, include: { flow: true, stepResults: { orderBy: { stepIndex: "asc" }, take: 100 } } } } });
    if (!found) throw new DefectError("Failure cluster not found.", 404);
    return found;
  }
  async function view(linkId: string) {
    return publicLink(await db.defectLink.findUniqueOrThrow({ where: { id: linkId }, include: { connection: { select: connectionSelect } } }));
  }
  async function acquire(link: DefectLink) {
    const token = randomUUID();
    const changed = await db.defectLink.updateMany({ where: { id: link.id, OR: [{ operationToken: null }, { operationExpiresAt: { lt: new Date() } }] }, data: { operationToken: token, operationExpiresAt: new Date(Date.now() + 120_000) } });
    if (!changed.count) throw new DefectError("This issue is already being updated. Refresh in a moment.", 409);
    return token;
  }
  async function saveRemote(link: DefectLink, token: string, issue: RemoteIssue) {
    const saved = await db.defectLink.updateMany({ where: { id: link.id, operationToken: token }, data: { issueId: issue.id, issueKey: issue.key, issueUrl: issue.url, remoteStatus: issue.status, remoteState: issue.state, syncState: "linked", lastError: null, lastSyncedAt: new Date(), ...operationData } });
    if (!saved.count) throw new DefectError("Issue ownership changed; refresh to reconcile the existing issue.", 409);
    return view(link.id);
  }
  async function description(workspaceId: string, item: Awaited<ReturnType<typeof cluster>>, marker: string, includeEvidenceLinks: boolean, credential: string) {
    const origin = new URL(process.env.PUBLIC_APP_URL || "http://localhost:5173");
    if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password) throw new DefectError("Configure a valid PUBLIC_APP_URL before exporting defects.");
    const base = origin.origin;
    const run = item.runs[0];
    const values = await db.environmentVariable.findMany({ where: { isSecret: true, environment: { workspaceId } }, select: { value: true } });
    const secrets: string[] = [credential];
    for (const value of values) {
      try { secrets.push(decryptSecret(value.value)); } catch { throw new DefectError("An environment secret could not be decrypted. Repair it before exporting failure details."); }
    }
    const lines = ["QA failure detected in TestImprint", "", `Failure: ${item.title}`, `Category: ${item.category}`, `Priority: ${item.priority}`, `Occurrences: ${item.occurrences}`, `Last seen: ${item.lastSeenAt.toISOString()}`, "", "Investigation and reproduction evidence (workspace sign-in required):", `${base}/dashboard/quality?tab=incidents&cluster=${encodeURIComponent(item.id)}`];
    if (run) {
      lines.push(`Flow: ${run.flow.name}`, `Browser: ${run.browser}`, `Environment: ${run.environment}`, `Run: ${base}/dashboard/runs/${encodeURIComponent(run.id)}`, "", "Reproduction sequence (input values omitted):");
      for (const step of run.stepResults.slice(0, 30)) lines.push(`${step.stepIndex + 1}. ${step.action} — ${step.status}`);
      if (includeEvidenceLinks) {
        lines.push("", "Screenshot evidence links (workspace sign-in required; no image bytes uploaded):");
        for (const step of run.stepResults.filter((step) => step.screenshotPath).slice(0, 5)) lines.push(`${base}/api/runs/${encodeURIComponent(run.id)}/steps/${step.stepIndex}/image`);
      }
    }
    lines.push("", "Tracker status is separate from TestImprint verification. Resolve the failure only after a new passing verification run.");
    // A secret coinciding with part of the fixed marker must not break recovery.
    return { title: maskSecrets(`[QA] ${item.title}`, secrets).slice(0, 200), body: `${maskSecrets(lines.join("\n"), secrets)}\n\n${marker}` };
  }
  return {
    async context(workspaceId: string, clusterId: string) {
      const item = await cluster(workspaceId, clusterId);
      return { ...item, resolutionEvidence: safeJson(item.resolutionEvidence, []), runs: item.runs.map((run) => ({ id: run.id, status: run.status, environment: run.environment, browser: run.browser, deviceProfileKey: run.deviceProfileKey, environmentId: run.environmentId, targetUrl: run.targetUrl, createdAt: run.createdAt, flow: { id: run.flow.id, name: run.flow.name } })) };
    },
    async connections(workspaceId: string) { return (await db.defectConnection.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } })).map(publicConnection); },
    async createConnection(workspaceId: string, input: { name: string; provider: DefectProvider; token: string; config: Record<string, unknown> }) {
      let config;
      try { config = validateDefectConfig(input.provider, input.config); } catch (error) { throw new DefectError(safeError(error)); }
      const saved = await db.defectConnection.create({ data: { workspaceId, name: input.name.trim(), provider: input.provider, config: JSON.stringify(config), encryptedToken: encryptSecret(input.token) } });
      return publicConnection(saved);
    },
    async updateConnection(workspaceId: string, id: string, input: { name?: string; token?: string; enabled?: boolean; config?: Record<string, unknown> }) {
      return db.$transaction(async (tx) => {
        const current = await tx.defectConnection.findFirst({ where: { id, workspaceId } });
        if (!current) throw new DefectError("Defect connection not found.", 404);
        let config = JSON.parse(current.config);
        if (input.config) {
          try { config = validateDefectConfig(current.provider as DefectProvider, input.config); } catch (error) { throw new DefectError(safeError(error)); }
          const original = JSON.parse(current.config);
          const target = current.provider === "github" ? ["repo"] : current.provider === "linear" ? ["teamId"] : current.provider === "clickup" ? ["listId"] : ["siteUrl", "projectKey"];
          if (target.some((key) => config[key] !== original[key]) && await tx.defectLink.count({ where: { connectionId: id } })) throw new DefectError("A linked connection's destination cannot change. Add a new connection for another project.", 409);
        }
        return publicConnection(await tx.defectConnection.update({ where: { id }, data: { ...(input.name === undefined ? {} : { name: input.name.trim() }), ...(input.enabled === undefined ? {} : { enabled: input.enabled }), ...(input.token ? { encryptedToken: encryptSecret(input.token) } : {}), config: JSON.stringify(config) } }));
      });
    },
    async verifyConnection(workspaceId: string, id: string) {
      const current = await connection(workspaceId, id, false);
      try { return { ok: true, target: await defectProvider(current, decryptSecret(current.encryptedToken), transport).verify() }; } catch (error) { throw new DefectError(safeError(error), 502); }
    },
    async links(workspaceId: string, clusterId: string) {
      await cluster(workspaceId, clusterId);
      return (await db.defectLink.findMany({ where: { workspaceId, clusterId }, include: { connection: { select: connectionSelect } }, orderBy: { createdAt: "asc" } })).map(publicLink);
    },
    async createIssue(workspaceId: string, clusterId: string, connectionId: string, includeEvidenceLinks = false) {
      const item = await cluster(workspaceId, clusterId);
      // Reserve under the same transaction as the destination read; an admin
      // cannot move a connection between that read and its first durable link.
      const reservation = await db.$transaction(async (tx) => {
        const current = await tx.defectConnection.findFirst({ where: { id: connectionId, workspaceId } });
        if (!current) throw new DefectError("Defect connection not found.", 404);
        if (!current.enabled) throw new DefectError("Enable this defect connection first.", 409);
        const link = await tx.defectLink.upsert({ where: { clusterId_connectionId: { clusterId, connectionId } }, create: { workspaceId, clusterId, connectionId }, update: {} });
        return { current, link };
      });
      const current = reservation.current;
      let link = reservation.link;
      if (link.issueId) return view(link.id);
      const token = await acquire(link);
      // Another operation may have completed between the initial read and CAS.
      link = await db.defectLink.findUniqueOrThrow({ where: { id: link.id } });
      if (link.issueId) {
        await db.defectLink.updateMany({ where: { id: link.id, operationToken: token }, data: operationData });
        return view(link.id);
      }
      let uncertain = link.syncState === "uncertain";
      let createSent = false;
      try {
        const credential = decryptSecret(current.encryptedToken);
        const provider = defectProvider(current, credential, transport);
        const marker = `testimprint-defect-${link.id}`;
        // ClickUp cannot search by marker server-side. Only scan a List when
        // a previous POST may have succeeded, never for a brand new link.
        const existing = current.provider === "clickup" && !uncertain ? null : await provider.find(link.id, marker, link.createdAt);
        if (existing) return await saveRemote(link, token, existing);
        if (uncertain) throw new DefectError(current.provider === "clickup"
          ? "ClickUp has not confirmed creation. Check the List and try Find created task again. No second task will be created."
          : "Creation was not confirmed. Refresh to find the existing tracker issue. Another issue will not be created.", 409);
        const content = await description(workspaceId, item, marker, includeEvidenceLinks, credential);
        // Persist uncertainty BEFORE sending a write: a crash can never cause
        // an automatic second POST when provider search indexing is delayed.
        const reserved = await db.defectLink.updateMany({ where: { id: link.id, operationToken: token, operationExpiresAt: { gt: new Date() } }, data: { syncState: "uncertain" } });
        if (!reserved.count) throw new DefectError("Issue ownership changed before creation. Refresh to reconcile.", 409);
        uncertain = true;
        createSent = true;
        const issue = await provider.create(link.id, marker, content.title, content.body);
        return await saveRemote(link, token, issue);
      } catch (error) {
        // A failed lookup must never erase an earlier ambiguous POST result.
        const state = uncertain && !(createSent && error instanceof DefectProviderError && error.definite) ? "uncertain" : "error";
        await db.defectLink.updateMany({ where: { id: link.id, operationToken: token }, data: { syncState: state, lastError: safeError(error), lastSyncedAt: new Date(), ...operationData } });
        throw error instanceof DefectError ? error : new DefectError(safeError(error), 502);
      }
    },
    async refresh(workspaceId: string, id: string, reopen = false) {
      const link = await db.defectLink.findFirst({ where: { id, workspaceId } });
      if (!link) throw new DefectError("Linked issue not found.", 404);
      if (!link.issueId && reopen) throw new DefectError("Find the linked issue before reopening it.", 409);
      if (!link.issueId) return this.createIssue(workspaceId, link.clusterId, link.connectionId);
      const current = await connection(workspaceId, link.connectionId);
      if (reopen) {
        const item = await cluster(workspaceId, link.clusterId);
        if (!["open", "acknowledged"].includes(item.status)) throw new DefectError("Reopen the tracker only for an active failure.", 409);
      }
      const token = await acquire(link);
      try {
        const provider = defectProvider(current, decryptSecret(current.encryptedToken), transport);
        const issue = reopen ? await provider.reopen(link.issueId) : await provider.get(link.issueId);
        return await saveRemote(link, token, issue);
      } catch (error) {
        await db.defectLink.updateMany({ where: { id, operationToken: token }, data: { lastError: safeError(error), lastSyncedAt: new Date(), ...operationData } });
        throw new DefectError(safeError(error), 502);
      }
    },
  };
}

export const defectService = createDefectService();
let syncing = false;
/** Read-only status polling. Tracker closure never changes canonical triage. */
export async function syncDefectLinks(): Promise<void> {
  if (syncing) return;
  syncing = true;
  try {
    const links = await prisma.defectLink.findMany({ where: { connection: { enabled: true }, AND: [{ OR: [{ issueId: { not: null } }, { syncState: "uncertain" }] }, { OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: new Date(Date.now() - 300_000) } }] }] }, orderBy: { lastSyncedAt: "asc" }, take: 5 });
    await Promise.allSettled(links.map((link) => defectService.refresh(link.workspaceId, link.id)));
  } catch { console.warn("[defects] Status sync deferred; stored links remain available."); } finally { syncing = false; }
}
