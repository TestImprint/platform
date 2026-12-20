import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { githubRequest } from "./github-app";

export const impactRuleSchema = z.object({ suiteId: z.string().min(1), name: z.string().trim().min(1).max(150), pathPattern: z.string().trim().min(1).max(500).refine((value) => !value.includes("\\") && !value.startsWith("/") && !value.split("/").includes(".."), "Use a repository-relative glob without traversal."), moduleName: z.string().trim().max(150).nullable().optional(), flowIds: z.array(z.string().min(1)).min(1).max(250), mandatorySmoke: z.boolean().default(false), enabled: z.boolean().default(true) }).strict();
export type ChangedFiles = { files: string[]; complete: boolean; error?: string };
export type ImpactSelection = { mode: "selected" | "full"; selectedFlowIds: string[]; changedFiles: string[]; fallbackReason?: string; reasons: Array<{ flowId: string; name: string; reasons: string[] }>; skipped: Array<{ flowId: string; name: string; reason: string }> };
type ImpactClient = Pick<Prisma.TransactionClient, "suite" | "impactRule">;
export function matchesImpactPath(pattern: string, file: string): boolean {
  const patterns = pattern.split("/"), parts = file.split("/");
  const segmentMatches = (glob: string, value: string) => {
    let p = 0, v = 0, star = -1, retry = 0;
    while (v < value.length) {
      if (glob[p] === "?" || glob[p] === value[v]) { p++; v++; }
      else if (glob[p] === "*") { star = p++; retry = v; }
      else if (star >= 0) { p = star + 1; v = ++retry; }
      else return false;
    }
    while (glob[p] === "*") p++;
    return p === glob.length;
  };
  // Memoized segment traversal bounds ** matching without regex backtracking.
  const memo = new Map<string, boolean>();
  const match = (p: number, f: number): boolean => {
    const key = `${p}:${f}`; if (memo.has(key)) return memo.get(key)!;
    const result = p === patterns.length ? f === parts.length : patterns[p] === "**" ? match(p + 1, f) || f < parts.length && match(p, f + 1) : f < parts.length && segmentMatches(patterns[p], parts[f]) && match(p + 1, f + 1);
    memo.set(key, result); return result;
  };
  return match(0, 0);
}
export async function selectImpactedFlows(client: ImpactClient, input: { workspaceId: string; suiteId: string } & ChangedFiles): Promise<ImpactSelection> {
  const suite = await client.suite.findFirst({ where: { id: input.suiteId, workspaceId: input.workspaceId }, include: { suiteFlows: { include: { flow: { select: { id: true, name: true } } }, orderBy: { position: "asc" } } } });
  if (!suite) throw new Error("Suite not found.");
  const flows = suite.suiteFlows.map((row) => row.flow);
  const files = [...new Set(input.files)].sort();
  const full = (reason: string): ImpactSelection => ({ mode: "full", selectedFlowIds: flows.map((flow) => flow.id), changedFiles: files, fallbackReason: reason, reasons: flows.map((flow) => ({ flowId: flow.id, name: flow.name, reasons: [`Full suite: ${reason}`] })), skipped: [] });
  if (!input.complete || input.error) return full(input.error || "Changed-file retrieval was incomplete.");
  if (!files.length) return full("No reliable changed files were provided.");
  const rules = await client.impactRule.findMany({ where: { workspaceId: input.workspaceId, suiteId: suite.id, enabled: true }, orderBy: { createdAt: "asc" } });
  if (!rules.length) return full("No enabled impact mappings exist for this suite.");
  const validFlowIds = new Set(flows.map((flow) => flow.id));
  const selected = new Map<string, string[]>();
  const covered = new Set<string>();
  for (const rule of rules) {
    let ids: string[]; try { ids = JSON.parse(rule.flowIds); } catch { return full("An impact mapping is invalid."); }
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !validFlowIds.has(id))) return full("An impact mapping references a flow outside the current suite.");
    const matched = files.filter((file) => matchesImpactPath(rule.pathPattern, file));
    if (!rule.mandatorySmoke) matched.forEach((file) => covered.add(file));
    if (rule.mandatorySmoke || matched.length) for (const id of ids) selected.set(id, [...(selected.get(id) || []), rule.mandatorySmoke ? `Mandatory smoke: ${rule.name}` : `${rule.name}${rule.moduleName ? ` (${rule.moduleName})` : ""}: ${matched.join(", ")}`]);
  }
  if (covered.size !== files.length) return full("Some changed paths have no mapping; selection could omit impacted behavior.");
  if (!selected.size) return full("No safe test selection could be made.");
  return { mode: "selected", changedFiles: files, selectedFlowIds: flows.filter((flow) => selected.has(flow.id)).map((flow) => flow.id), reasons: flows.filter((flow) => selected.has(flow.id)).map((flow) => ({ flowId: flow.id, name: flow.name, reasons: selected.get(flow.id)! })), skipped: flows.filter((flow) => !selected.has(flow.id)).map((flow) => ({ flowId: flow.id, name: flow.name, reason: "No changed path matched this flow and it is not mandatory smoke." })) };
}

/** GitHub caps this endpoint at 3000 files; a bounded 1000-file scan fails safe above that. */
export async function fetchPullRequestChangedFiles(repoSlug: string, prNumber: number, sha: string, token: string, request: typeof githubRequest = githubRequest): Promise<ChangedFiles> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoSlug) || !Number.isSafeInteger(prNumber) || prNumber < 1 || !/^[a-f0-9]{40,64}$/i.test(sha)) return { files: [], complete: false, error: "Pull request metadata was invalid." };
  const base = `/repos/${repoSlug}/pulls/${prNumber}`;
  const files = new Set<string>();
  try {
    const pr = await request<{ changed_files: number; head: { sha: string } }>(base, token);
    if (pr.head?.sha !== sha || !Number.isSafeInteger(pr.changed_files) || pr.changed_files < 1 || pr.changed_files > 1000) return { files: [], complete: false, error: "Changed-file count or commit could not be safely verified (scan limit: 1000 files)." };
    let entries = 0;
    for (let page = 1; page <= 10 && entries < pr.changed_files; page++) {
      const rows = await request<Array<{ filename: string; previous_filename?: string }>>(`${base}/files?per_page=100&page=${page}`, token);
      if (!Array.isArray(rows) || rows.length > 100 || !rows.length) throw new Error("Incomplete changed-file response.");
      for (const row of rows) {
        if (typeof row.filename !== "string" || !row.filename || row.filename.length > 1000 || row.previous_filename !== undefined && typeof row.previous_filename !== "string") throw new Error("Invalid changed-file response.");
        files.add(row.filename); if (row.previous_filename) files.add(row.previous_filename);
      }
      entries += rows.length;
      if (rows.length < 100 && entries !== pr.changed_files) throw new Error("Changed-file response was truncated.");
    }
    if (entries !== pr.changed_files) throw new Error("Changed-file count did not match the complete response.");
    const current = await request<{ changed_files: number; head: { sha: string } }>(base, token);
    if (current.head?.sha !== sha || current.changed_files !== entries) throw new Error("Pull request changed while files were fetched.");
    return { files: [...files].sort(), complete: true };
  } catch { return { files: [...files].sort(), complete: false, error: "GitHub changed-file retrieval failed or was incomplete." }; }
}
