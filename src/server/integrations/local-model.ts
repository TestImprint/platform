import { createHash } from "node:crypto";
import { z } from "zod";
import type { LocalFormat, SyncFile, SyncItem } from "../../lib/sync";

export class LocalSyncError extends Error {
  constructor(message: string) { super(message); this.name = "LocalSyncError"; }
}

const id = z.string().regex(/^[a-zA-Z0-9._-]{1,240}$/);
const step = z.object({ instruction: z.string().max(16_384), expectedResult: z.string().max(16_384).nullable() }).strict();
const metadataSchema = z.object({
  id, parentId: id.nullable().optional(),
  description: z.string().max(65_536).nullable().optional(),
  status: z.enum(["draft", "active", "archived"]).optional(),
  priority: z.enum(["critical", "high", "medium", "low"]).optional(),
  tags: z.array(z.string().max(200)).max(100).optional(),
  steps: z.array(step).max(1_000).optional(),
  sourceSteps: z.string().regex(/^[a-f0-9]{32}$/).optional(),
}).strict();
const itemSchema = metadataSchema.omit({ sourceSteps: true }).extend({
  kind: z.enum(["suite", "case"]), title: z.string().min(1).max(200), parentId: id.nullable(),
  description: z.string().max(65_536).nullable(), file: z.string().optional(), pushBlocked: z.string().optional(),
});
export type Metadata = z.infer<typeof metadataSchema>;
export const marker = "testimprint:v1 ";
export const key = (item: Pick<SyncItem, "kind" | "id">) => item.kind + ":" + item.id;
export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
export const children = (items: SyncItem[], parentId: string | null) => items.filter(item => item.parentId === parentId);
export const LIMIT = 1000;
export const DEPTH = 12;

// The same editable metadata is safe inside a JS block comment and an XML
// comment. Neither comment can be terminated by a manual step or description.
export function metadata(item: SyncItem, extra: Partial<Pick<Metadata, "parentId" | "sourceSteps">> = {}) {
  const { id, description, status = "draft", priority = "medium", tags = [], steps = [] } = item;
  const data = item.kind === "suite" ? { id, description, ...extra } : { id, description, status, priority, tags, steps, ...extra };
  return marker + JSON.stringify(data).replace(/[*<>\u2028\u2029\ufffe\uffff]|-(?=-)/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function readMetadata(value: string): Metadata {
  try {
    if (value.startsWith(marker)) {
      const parsed = JSON.parse(value.slice(marker.length));
      // Bound arrays before schema validation can allocate one error per entry.
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length > 8
          || parsed.steps?.length > LIMIT || parsed.tags?.length > 100) throw new LocalSyncError("Oversized sync metadata.");
      return metadataSchema.parse(parsed);
    }
  } catch { /* Never echo uploaded contents in a validation error. */ }
  throw new LocalSyncError("Invalid TestImprint metadata. Restore the original sync comment.");
}

export function catalogBuilder(file: string) {
  const items: SyncItem[] = [];
  const occurrences = new Map<string, number>();
  function add(kind: SyncItem["kind"], title: string, parentId: string | null, meta?: Metadata, qualifier?: string): SyncItem {
    if (items.length >= LIMIT) throw new LocalSyncError("Sync supports up to 1,000 cases and suites.");
    const signature = fingerprint([file, kind, parentId, title, qualifier]);
    const ordinal = (occurrences.get(signature) ?? 0) + 1;
    occurrences.set(signature, ordinal);
    const item: SyncItem = {
      kind, file, title, parentId, id: meta?.id ?? `src-${signature}-${ordinal}`, description: meta?.description ?? null,
      ...(kind === "case" ? { status: meta?.status ?? "active", priority: meta?.priority ?? "medium", tags: meta?.tags ?? [], steps: meta?.steps ?? [] } : {}),
    };
    items.push(item);
    return item;
  }
  return { items, add };
}

export function checkItems(items: SyncItem[]) {
  if (!Array.isArray(items) || items.length > LIMIT) throw new LocalSyncError("Sync supports up to 1,000 cases and suites.");
  const byKey = new Map<string, SyncItem>();
  let bytes = 0;
  for (const item of items) {
    if (!itemSchema.safeParse(item).success || !item.title.trim() || /[\uFFFE\uFFFF\p{Cc}]/u.test(item.title.replace(/[\r\n\t]/g, ""))) {
      throw new LocalSyncError("Invalid case or suite. Use a title of 1–200 characters and valid case metadata.");
    }
    if (byKey.has(key(item))) throw new LocalSyncError("Duplicate sync ID. Keep only one copy of each linked case or suite.");
    byKey.set(key(item), item);
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (bytes > 8 * 1024 * 1024) throw new LocalSyncError("Sync metadata exceeds 8 MiB. Select a smaller batch.");
  }
  for (const item of items) {
    let parent = item.parentId;
    let depth = item.kind === "suite" ? 1 : 0;
    while (parent !== null) {
      const suite = byKey.get("suite:" + parent);
      if (!suite) throw new LocalSyncError("Include the parent suite of every selected item.");
      if (++depth > DEPTH) throw new LocalSyncError("Suite hierarchy is cyclic or exceeds 12 levels.");
      parent = suite.parentId;
    }
  }
  return byKey;
}

export function checkFiles(format: LocalFormat | "python" | "csharp", files: SyncFile[]) {
  if (!["playwright", "cypress", "junit", "xunit", "python", "csharp"].includes(format)) throw new LocalSyncError("Unknown local sync format.");
  if (!Array.isArray(files) || files.length > 50) throw new LocalSyncError("Sync up to 50 files at once.");
  const names = new Set<string>();
  const source = format === "playwright" || format === "cypress";
  let bytes = 0;
  for (const file of files) {
    const path = file?.path;
    if (typeof path !== "string" || path.length > 240 || /[\\:*?"<>|\p{Cc}]/u.test(path) ||
      path.split("/").some(part => !part || part === "." || part === ".." || /[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
      throw new LocalSyncError("Use safe relative file paths with no absolute paths or parent directories.");
    }
    if (format === "python" || format === "csharp") {
      const ext = format === "python" ? ".py" : ".cs";
      if (!path.toLowerCase().endsWith(ext)) throw new LocalSyncError("Choose " + ext + " files.");
    } else if (source ? !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) : !/\.xml$/i.test(path)) {
      throw new LocalSyncError(source ? "Choose JavaScript or TypeScript spec files." : "Choose XML files.");
    }
    const normalized = path.normalize("NFC").toLowerCase();
    if (names.has(normalized)) throw new LocalSyncError("Duplicate file path. Select distinct relative paths.");
    names.add(normalized);
    if (typeof file.content !== "string" || file.content.includes("\0")) throw new LocalSyncError("Only UTF-8 text files are supported.");
    bytes += Buffer.byteLength(file.content);
    if (bytes > 4 * 1024 * 1024) throw new LocalSyncError("Sync up to 4 MiB at once. Select fewer files or cases.");
  }
}
