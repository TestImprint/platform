import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { SyncCatalog, SyncItem } from "../../lib/sync";
import { normalizeQaseSteps, QaseError, qaseTransport, type QaseStep } from "./qase";

const maxItems = 1_000;
const maxBytes = 8 * 1024 * 1024;
const pageSize = 100;
const invalid = "Qase returned invalid or incomplete sync data. Refresh the preview.";
const blockedSteps = "This case has rich Qase steps. Edit the steps in Qase to preserve their structure and data.";
const blockedFields = "This case uses a Qase status or priority without a TestImprint equivalent.";
const id = z.number().int().positive().max(2_147_483_647);
const count = z.number().int().nonnegative();
const text = z.string().trim().transform((s) => s.replace(/\r\n?/g, "\n"));
const title = text.pipe(z.string().min(1).max(200).regex(/^[^\uFFFE\uFFFF\p{Cc}]+$/u));
const description = text.pipe(z.string().max(65_536)).nullable();
const tag = text.pipe(z.string().max(200));
const page = z.object({ total: count, filtered: count.nullish(), count: count.optional(), entities: z.array(z.unknown()).max(pageSize) });
const base = z.object({ id, title, description: description.optional(), preconditions: text.nullish() });
const suite = base.extend({ parent_id: id.nullish() });
const testCase = base.extend({
  suite_id: id.nullish(), priority: count.nullish(), status: count.nullish(),
  tags: z.array(z.union([tag, z.object({ title: tag }).transform((item) => item.title)])).max(100).nullish(),
  steps_type: z.string().nullish(), steps: z.array(z.record(z.string(), z.unknown())).max(1_000).nullish(),
  postconditions: text.nullish(), attachments: z.unknown().optional(), custom_fields: z.unknown().optional(),
  parameters: z.unknown().optional(), params: z.unknown().optional(),
});
const local = z.object({
  kind: z.enum(["suite", "case"]), title, description, parentId: z.string().nullable(),
  priority: z.string().optional(), status: z.string().optional(), tags: z.array(tag).max(100).optional(),
  steps: z.array(z.object({
    instruction: text.pipe(z.string().min(1).max(16_384)),
    expectedResult: text.pipe(z.string().max(16_384)).nullable(),
  })).max(1_000).optional(),
});

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new QaseError(invalid);
  return result.data;
}

function remoteId(value: string) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,9}$/.test(value) || !id.safeParse(Number(value)).success) {
    throw new QaseError("Select a valid Qase case or suite number.", true);
  }
  return Number(value);
}

type Request = ReturnType<typeof qaseTransport>["request"];
type Field = "status" | "priority";
type Fields = Record<Field, Map<string, number>>;
const systemField = z.object({
  slug: z.string(),
  options: z.array(z.object({ id: count, slug: z.string() })).nullish(),
});

// Qase workspaces can assign their own option IDs. Never send an unmapped local
// value, even when the option list contains only a subset of the usual fields.
async function loadFields(request: Request, warnings: Set<string>): Promise<Fields> {
  let raw: unknown;
  try { raw = await request("system_field"); }
  catch (error) {
    if (!(error instanceof QaseError) || ![403, 404].includes(error.httpStatus ?? 0)) throw error;
  }
  const response = z.array(systemField).safeParse(raw);
  const fields: Fields = { status: new Map(), priority: new Map() };
  for (const name of ["status", "priority"] as const) {
    const options = response.data?.find((field) => field.slug === name)?.options;
    if (!options?.length) {
      warnings.add("Qase field settings were unavailable. Check the default status and priority mappings before syncing.");
      fields[name] = name === "status"
        ? new Map([["active", 0], ["draft", 1], ["archived", 2]])
        : new Map([["high", 1], ["medium", 2], ["low", 3]]);
      continue;
    }
    for (const option of options) {
      const slug = option.slug.toLowerCase();
      const label = name === "status" ? (slug === "actual" ? "active" : slug === "deprecated" ? "archived" : slug) : slug;
      const allowed = name === "status" ? ["active", "draft", "archived"] : ["critical", "high", "medium", "low"];
      if (allowed.includes(label)) fields[name].set(label, option.id);
    }
  }
  return fields;
}

function hasData(value: unknown) {
  return !!value && (typeof value !== "object" || Object.keys(value).length > 0);
}

function checkTree(items: SyncItem[]) {
  const parents = new Map(items.filter((item) => item.kind === "suite").map((item) => [item.id, item.parentId]));
  for (const item of items) {
    let cursor = item.kind === "suite" ? item.id : item.parentId;
    for (let depth = 0; cursor !== null; depth++) {
      if (depth >= 12 || !parents.has(cursor)) throw new QaseError("The Qase suite tree has a missing parent, a cycle or more than 12 levels.");
      cursor = parents.get(cursor)!;
    }
  }
}

export function qaseSyncClient(project: string, token: string, transport: typeof fetch = fetch) {
  const { code, request } = qaseTransport(project, token, transport);
  const warnings = new Set<string>();
  // Keep presentation metadata out of the shared sync format, fingerprints
  // and outbound Qase writes. This client belongs to one preview/apply.
  const sourceSteps = new Map<string, QaseStep[]>();
  let mapping: Promise<Fields> | undefined;
  const fields = () => mapping ??= loadFields(request, warnings);

  function common(item: z.infer<typeof base>) {
    if (item.preconditions) warnings.add("Qase preconditions remain in Qase.");
    return { id: String(item.id), title: item.title, description: item.description || null };
  }

  async function normalize(kind: SyncItem["kind"], raw: unknown): Promise<SyncItem> {
    if (kind === "suite") {
      const item = parse(suite, raw);
      return { ...common(item), kind, parentId: item.parent_id?.toString() ?? null };
    }
    const data = parse(testCase, raw);
    if ([data.custom_fields, data.parameters, data.params, data.attachments, data.postconditions].some(hasData)) {
      warnings.add("Custom fields, parameters, attachments and postconditions remain in Qase.");
    }
    const options = await fields();
    const lookup = (field: Field) => [...options[field]].find(([, value]) => value === data[field])?.[0];
    const priority = lookup("priority");
    const status = lookup("status");
    const unsupported = (!priority && !!data.priority) || (!status && data.status != null);
    const steps = data.steps ?? [];
    const rich = (!!data.steps_type && data.steps_type !== "classic") || steps.some((step) =>
      [step.shared, step.shared_step_hash, step.shared_step_nested_hash, step.data,
        step.attachments, step.steps, step.value].some(hasData));
    const pushBlocked = rich ? blockedSteps : unsupported ? blockedFields : undefined;
    if (rich) warnings.add("Cases with rich, nested or shared Qase steps import as text. Edit those cases in Qase.");
    if (unsupported) warnings.add("Some Qase fields have no local equivalent. Check the imported status and priority before using those cases.");
    const normalized = normalizeQaseSteps(steps);
    sourceSteps.set(String(data.id), normalized);
    const result: SyncItem = {
      ...common(data), kind, parentId: data.suite_id?.toString() ?? null,
      status: status ?? "active", priority: priority ?? "medium", tags: [...new Set(data.tags?.filter(Boolean))],
      steps: normalized.map(({ instruction, expectedResult }) => ({ instruction, expectedResult })),
      ...(pushBlocked && { pushBlocked }),
    };
    parse(local, result);
    return result;
  }

  async function list(): Promise<SyncCatalog> {
    const items: SyncItem[] = [];
    let bytes = 0;
    for (const kind of ["suite", "case"] as const) {
      const seen = new Set<string>();
      let total: number | undefined;
      do {
        const data = parse(page, await request(`${kind}/${code}?offset=${seen.size}&limit=${pageSize}`));
        const size = data.filtered ?? data.total;
        if (items.length - seen.size + size > maxItems) throw new QaseError("Qase sync supports up to 1,000 cases and suites combined.");
        if ((total !== undefined && total !== size) || (data.count !== undefined && data.count !== data.entities.length) ||
            (seen.size < size && !data.entities.length) || seen.size + data.entities.length > size) throw new QaseError(invalid);
        total = size;
        bytes += Buffer.byteLength(JSON.stringify(data.entities));
        if (bytes > maxBytes) throw new QaseError("The Qase catalog exceeds 8 MiB.");
        for (const entity of data.entities) {
          const item = await normalize(kind, entity);
          if (seen.has(item.id)) throw new QaseError(invalid);
          seen.add(item.id);
          items.push(item);
        }
      } while (seen.size < total);
    }
    checkTree(items);
    await fields();
    return { items, warnings: [...warnings] };
  }

  async function read(kind: SyncItem["kind"], number: number) {
    const item = await normalize(kind, await request(`${kind}/${code}/${number}`));
    if (item.id !== String(number)) throw new QaseError(invalid);
    return item;
  }

  async function prepare(input: SyncItem, previous?: SyncItem) {
    const parsed = local.safeParse(input);
    if (!parsed.success) throw new QaseError("Check the Qase title, description and step limits.", true);
    const item = parsed.data;
    if (previous && previous.kind !== item.kind) throw new QaseError("Qase item type changed. Refresh the preview.", true);
    if (previous?.pushBlocked || input.pushBlocked) throw new QaseError("This item cannot be edited safely outside Qase.", true);
    const target = previous ? remoteId(previous.id) : undefined;
    const parent = item.parentId === null ? null : remoteId(item.parentId);
    const body: Record<string, unknown> = {};
    if (item.title !== previous?.title) body.title = item.title;
    if (item.description !== previous?.description && (previous || item.description)) body.description = item.description ?? "";
    if (item.parentId !== previous?.parentId && (previous || parent !== null)) {
      if (item.kind === "suite" && target === parent) throw new QaseError("A suite cannot contain itself.", true);
      if (item.kind === "case" && !parent) throw new QaseError("Move the case to the project root in Qase first.", true);
      body[item.kind === "case" ? "suite_id" : "parent_id"] = parent;
    }
    if (item.kind === "case") {
      const options = await fields();
      for (const name of ["priority", "status"] as const) {
        const label = item[name] ?? previous?.[name] ?? (name === "priority" ? "medium" : "draft");
        if (label === previous?.[name]) continue;
        const value = options[name].get(label);
        if (value === undefined) throw new QaseError(`Choose a ${name} available in the connected Qase workspace.`, true);
        body[name] = value;
      }
      if (item.tags && !isDeepStrictEqual(item.tags, previous?.tags)) body.tags = item.tags;
      if (item.steps && !isDeepStrictEqual(item.steps, previous?.steps)) {
        body.steps = item.steps.map((step) => ({ action: step.instruction, expected_result: step.expectedResult ?? "" }));
      }
    }
    if (Buffer.byteLength(JSON.stringify(body)) > 4 * 1024 * 1024) throw new QaseError("The Qase request exceeds 4 MiB.", true);
    if (previous && target && !isDeepStrictEqual(await read(item.kind, target), previous)) {
      throw new QaseError("This Qase item changed. Refresh the preview before updating it.", true);
    }
    return { kind: item.kind, body, target };
  }

  async function save(item: SyncItem, previous?: SyncItem): Promise<SyncItem> {
    const { kind, body, target } = await prepare(item, previous).catch((error) => {
      // No mutation has been attempted if validation, field lookup or the preflight read fails.
      if (error instanceof QaseError) throw new QaseError(error.message, true, error.stopBatch, error.httpStatus);
      throw new QaseError("Could not prepare the Qase update.", true);
    });
    if (previous && !Object.keys(body).length) return previous;
    const path = target ? `${kind}/${code}/${target}` : `${kind}/${code}`;
    const raw = await request(path, { method: target ? "PATCH" : "POST", body });
    // Once the write may have landed, even a definitive 404 on readback is ambiguous.
    try {
      const receipt = parse(z.object({ id }), raw);
      if (target && receipt.id !== target) throw new QaseError(invalid);
      return await read(kind, receipt.id);
    } catch (error) {
      throw new QaseError("Qase may have saved this item. Check Qase and refresh before retrying.", false, error instanceof QaseError && error.stopBatch);
    }
  }

  return {
    list,
    caseSteps: (id: string) => sourceSteps.get(id),
    create: (item: SyncItem) => save(item),
    async update(item: SyncItem, previous: SyncItem) {
      if (!previous) throw new QaseError("Refresh the preview to identify the Qase item to update.", true);
      return save(item, previous);
    },
  };
}
