import { createHash } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Snapshot, SnapshotReview } from "../../lib/automation-studio";
import type { SyncItem } from "../../lib/sync";
import { prisma } from "../db";
import { checkFiles, checkItems, LIMIT, LocalSyncError } from "../integrations/local-model";
import { parseSpec } from "../integrations/local-spec";
import { updateLabRecord } from "../lab-records";

const kind = "automation.repository";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Entry = { id: string; title: string; file: string; hash: string };
type Baseline = { commit: string | null; entries: Entry[] };

export const snapshotSchema = z.object({
  source: z.enum(["playwright", "cypress"]),
  project: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u),
  commit: z.string().regex(/^([a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
  files: z.array(z.object({ path: z.string().min(1).max(240), content: z.string() }).strict()).min(1).max(50),
}).strict();

function inspect(input: Snapshot) {
  checkFiles(input.source, input.files);
  const items: SyncItem[] = [];
  const entries: Entry[] = [];
  const warnings: string[] = [];
  for (const file of input.files) {
    try {
      const parsed = parseSpec(input.source, file);
      items.push(...parsed.items);
      if (items.length > LIMIT) throw new LocalSyncError("Select up to 1,000 tests and suites.");
      if (parsed.omitted) warnings.push(file.path + " contains dynamic declarations. Only literal titles and inline callbacks can be tracked.");
      for (const { item, callStart, callEnd } of parsed.declarations) {
        if (item.kind !== "case") continue;
        entries.push({
          id: item.id, title: item.title, file: file.path,
          hash: digest([item, file.content.slice(callStart, callEnd)]),
        });
      }
    } catch (error) {
      if (error instanceof LocalSyncError) throw error;
      throw new LocalSyncError("Could not read test declarations. Check syntax and nesting.");
    }
  }
  checkItems(items);
  if (!entries.length) warnings.push("No static tests found. Check the format and directory before replacing a baseline.");
  return { entries, warnings };
}

export async function reviewSnapshot(workspaceId: string, input: Snapshot, save?: { revision: string; userId: string }): Promise<SnapshotReview> {
  const { entries, warnings } = inspect(input);
  // Match the project identity used by library-sync.
  const id = "repo_" + digest([workspaceId, input.source, input.project.normalize("NFC").toLowerCase()]);
  const record = await prisma.labRecord.findFirst({ where: { id, workspaceId, kind } });
  const baseline: Baseline = record ? JSON.parse(record.data) : { commit: null, entries: [] };
  const previous = new Map(baseline.entries.map(row => [row.id, row.hash]));
  const rows: SnapshotReview["rows"] = entries.map(({ id, file, title, hash }) => {
    const old = previous.get(id);
    previous.delete(id);
    return { id, file, title, state: !old ? "added" : old === hash ? "same" : "changed" };
  });
  for (const { id, file, title } of baseline.entries) {
    if (previous.has(id)) rows.push({ id, file, title, state: "deleted" });
  }
  const version = record?.version ?? 0;
  const revision = digest([id, version, input.commit, input.files]);
  if (save) {
    if (save.revision !== revision) throw new HTTPException(409, { message: "Snapshot or baseline changed. Preview it again." });
    const data: Baseline = { commit: input.commit ?? null, entries };
    if (record) await updateLabRecord(workspaceId, kind, id, version, { data });
    else await prisma.labRecord.create({ data: {
      id, workspaceId, kind, name: input.project, createdById: save.userId, status: "accepted", data: JSON.stringify(data),
    } });
  }
  return { rows, version, revision, baseline: baseline.commit, warnings };
}
