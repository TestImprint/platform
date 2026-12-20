import { normalizeAssertion, validatePublishedStep } from "../../lib/runner/assertions";
import { validateAdvancedStep } from "../../lib/runner/advanced-types";
import type { FlowStep } from "../../lib/runner/types";
import { normalizeExecutionParameters, normalizeSuiteExecutionConfig } from "../../lib/product-namespace";
import { mobileOptionsSchema } from "../device-lab";
import { Hono } from "hono";
import { captureFragmentRevision, changeDefinition } from "../definitions";
import { z } from "zod";
import { requireWorkspacePermission } from "../authorization";
import { prisma } from "../db";
import { requireAuth, type AppEnv } from "../middleware";
import { safeJson } from "../quality-intelligence";
import { readJsonWithSchema } from "../validation";
import { assertHostedTarget } from "../hosted-runners";

export const qualityLibraryRoutes = new Hono<AppEnv>();

const stepSchema = z.record(z.string(), z.unknown())
  .transform((raw) => normalizeAssertion(raw as FlowStep))
  .refine((step) => {
    try {
      validatePublishedStep(step);
      validateAdvancedStep(step);
      return true;
    } catch {
      return false;
    }
  }, { message: "Unsupported action or invalid assertion in fragment." });
const jsonRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

function parseCsv(csv: string): Array<Record<string, string>> {
  const table: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index];
    if (char === '"') {
      if (quoted && csv[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && csv[index + 1] === "\n") index += 1;
      row.push(value);
      if (row.some((cell) => cell.length > 0)) table.push(row);
      row = [];
      value = "";
    } else {
      value += char;
    }
  }
  row.push(value);
  if (row.some((cell) => cell.length > 0)) table.push(row);
  if (quoted) throw new Error("CSV contains an unterminated quoted value.");
  if (table.length === 0) return [];

  const headers = table[0].map((header) => header.trim());
  if (headers.some((header) => !header) || new Set(headers).size !== headers.length) {
    throw new Error("CSV headers must be non-empty and unique.");
  }
  return table.slice(1).map((cells) =>
    Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""])),
  );
}

const fragmentSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  steps: z.array(stepSchema).min(1).max(500),
});

qualityLibraryRoutes.get("/fragments", requireAuth, async (c) => {
  const fragments = await prisma.flowFragment.findMany({
    where: { workspaceId: c.get("workspaceId") },
    orderBy: { updatedAt: "desc" },
  });
  return c.json(fragments.map((fragment) => ({ ...fragment, steps: safeJson(fragment.steps, []) })));
});

qualityLibraryRoutes.post(
  "/fragments",
  requireAuth,
  requireWorkspacePermission("flows:write"),
  async (c) => {
    const body = await readJsonWithSchema(c, fragmentSchema);
    const fragment = await prisma.flowFragment.create({
      data: {
        workspaceId: c.get("workspaceId"),
        userId: c.get("userId"),
        name: body.name,
        description: body.description ?? null,
        steps: JSON.stringify(body.steps),
      },
    });
    await prisma.$transaction((tx) => captureFragmentRevision(tx, c.get("workspaceId"), fragment.id, c.get("userId")));
    return c.json({ ...fragment, steps: body.steps }, 201);
  },
);

qualityLibraryRoutes.patch(
  "/fragments/:id",
  requireAuth,
  requireWorkspacePermission("flows:write"),
  async (c) => {
    const id = c.req.param("id");
    const workspaceId = c.get("workspaceId");
    const existing = await prisma.flowFragment.findFirst({ where: { id, workspaceId } });
    if (!existing) return c.json({ error: "Fragment not found." }, 404);
    const body = await readJsonWithSchema(c, fragmentSchema.partial());
    if (Object.keys(body).length === 0) return c.json({ error: "No changes supplied." }, 400);
    const fragment = await changeDefinition(workspaceId, "fragment", id, c.get("userId"), (tx) => tx.flowFragment.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        ...(body.steps ? { steps: JSON.stringify(body.steps), version: { increment: 1 } } : {}),
      },
    }));
    return c.json({ ...fragment, steps: safeJson(fragment.steps, []) });
  },
);

qualityLibraryRoutes.delete(
  "/fragments/:id",
  requireAuth,
  requireWorkspacePermission("flows:write"),
  async (c) => {
    const id = c.req.param("id");
    const workspaceId = c.get("workspaceId");
    const existing = await prisma.flowFragment.findFirst({ where: { id, workspaceId } });
    if (!existing) return c.json({ error: "Fragment not found." }, 404);
    await prisma.flowFragment.delete({ where: { id } });
    return c.body(null, 204);
  },
);

qualityLibraryRoutes.post(
  "/fragments/:id/apply/:flowId",
  requireAuth,
  requireWorkspacePermission("flows:write"),
  async (c) => {
    const workspaceId = c.get("workspaceId");
    const [fragment, flow] = await Promise.all([
      prisma.flowFragment.findFirst({ where: { id: c.req.param("id"), workspaceId } }),
      prisma.flow.findFirst({ where: { id: c.req.param("flowId"), workspaceId } }),
    ]);
    if (!fragment || !flow) return c.json({ error: "Flow or fragment not found." }, 404);
    const fragmentIds = safeJson<string[]>(flow.fragmentIds, []);
    if (!fragmentIds.includes(fragment.id)) fragmentIds.push(fragment.id);
    await changeDefinition(workspaceId, "flow", flow.id, c.get("userId"), (tx) => tx.flow.update({
      where: { id: flow.id },
      data: { fragmentIds: JSON.stringify(fragmentIds) },
    }));
    return c.json({ flowId: flow.id, fragmentIds });
  },
);

const dataSetSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    rows: z.array(jsonRowSchema).max(10_000).optional(),
    csv: z.string().max(2_000_000).optional(),
  })
  .refine((value) => value.rows !== undefined || value.csv !== undefined, {
    message: "rows or csv is required.",
  });

qualityLibraryRoutes.get("/datasets", requireAuth, async (c) => {
  const includeRows = c.req.query("includeRows") === "true";
  const sets = await prisma.testDataSet.findMany({
    where: { workspaceId: c.get("workspaceId") },
    orderBy: { updatedAt: "desc" },
  });
  return c.json(
    sets.map((set) => ({
      ...set,
      columns: safeJson(set.columns, []),
      rows: includeRows ? safeJson(set.rows, []) : undefined,
    })),
  );
});

qualityLibraryRoutes.post(
  "/datasets",
  requireAuth,
  requireWorkspacePermission("flows:write"),
  async (c) => {
    const body = await readJsonWithSchema(c, dataSetSchema);
    let rows: Array<Record<string, string | number | boolean | null>>;
    try {
      rows = body.rows ?? parseCsv(body.csv ?? "");
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Invalid CSV." }, 400);
    }
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const set = await prisma.testDataSet.create({
      data: {
        workspaceId: c.get("workspaceId"),
        userId: c.get("userId"),
        name: body.name,
        columns: JSON.stringify(columns),
        rows: JSON.stringify(rows),
        rowCount: rows.length,
      },
    });
    return c.json({ ...set, columns, rows }, 201);
  },
);

qualityLibraryRoutes.delete(
  "/datasets/:id",
  requireAuth,
  requireWorkspacePermission("flows:write"),
  async (c) => {
    const id = c.req.param("id");
    const existing = await prisma.testDataSet.findFirst({
      where: { id, workspaceId: c.get("workspaceId") },
    });
    if (!existing) return c.json({ error: "Dataset not found." }, 404);
    await prisma.testDataSet.delete({ where: { id } });
    return c.body(null, 204);
  },
);

const executionConfigSchema = z.object({
  browsers: z.array(z.enum(["chromium", "firefox", "webkit"])).max(3).default(["chromium"]),
  environmentIds: z.array(z.string().min(1)).max(20).default([]),
  deviceProfileIds: z.array(z.string().min(1)).max(20).default([]),
  browserCloudTargetIds:z.array(z.string().min(1)).max(20).default([]),
  mobileDeviceIds: z.array(z.string().min(1)).max(20).default([]),
  mobileMode: z.enum(["web", "native"]).default("web"),
  appBuildId: z.string().min(1).nullable().default(null),
  mobileOptions: mobileOptionsSchema.default({}),
  datasetId: z.string().min(1).nullable().default(null),
  retryLimit: z.number().int().min(0).max(5).default(0),
  quarantineFlaky: z.boolean().default(false),
  accessibility: z.boolean().default(false),
  performance: z.boolean().default(false),
  parameters: z.record(z.string(), z.unknown()).default({}),
  maxRuns: z.number().int().min(1).max(250).default(250),
}).refine((config) => config.browserCloudTargetIds.length>0||config.mobileDeviceIds.length > 0 || config.browsers.length > 0, "Choose at least one browser or Device Lab target.");

qualityLibraryRoutes.get("/suites/:id/execution", requireAuth, async (c) => {
  const suite = await prisma.suite.findFirst({
    where: { id: c.req.param("id"), workspaceId: c.get("workspaceId") },
    select: { id: true, executionConfig: true },
  });
  return suite
    ? c.json({ id: suite.id, config: normalizeSuiteExecutionConfig(safeJson(suite.executionConfig, {})) })
    : c.json({ error: "Suite not found." }, 404);
});

qualityLibraryRoutes.put(
  "/suites/:id/execution",
  requireAuth,
  requireWorkspacePermission("quality:manage", "suites:write"),
  async (c) => {
    const id = c.req.param("id");
    const workspaceId = c.get("workspaceId");
    const config = await readJsonWithSchema(c, executionConfigSchema);
    assertHostedTarget(config);
    config.parameters = normalizeExecutionParameters(config.parameters);
    const suite = await prisma.suite.findFirst({ where: { id, workspaceId } });
    if (!suite) return c.json({ error: "Suite not found." }, 404);
    if (config.datasetId) {
      const dataSet = await prisma.testDataSet.findFirst({
        where: { id: config.datasetId, workspaceId },
      });
      if (!dataSet) return c.json({ error: "Dataset not found." }, 400);
    }
    const environments = await prisma.environment.count({
      where: { id: { in: config.environmentIds }, workspaceId },
    });
    if (environments !== config.environmentIds.length) {
      return c.json({ error: "One or more environments are invalid." }, 400);
    }
    const profileIds = config.deviceProfileIds.filter((id) => id !== "desktop");
    if ((await prisma.deviceProfile.count({ where: { workspaceId, id: { in: profileIds } } })) !== new Set(profileIds).size) return c.json({ error: "One or more device profiles are invalid." }, 400);
    if(config.browserCloudTargetIds.length&&config.mobileDeviceIds.length)return c.json({error:"Choose desktop cloud targets or Device Lab targets."},400);
    if(await prisma.labRecord.count({where:{workspaceId,kind:"browser-cloud.target",status:"active",id:{in:config.browserCloudTargetIds}}})!==new Set(config.browserCloudTargetIds).size)return c.json({error:"One or more desktop cloud targets are invalid."},400);
    if (config.mobileDeviceIds.length && config.deviceProfileIds.length) return c.json({ error: "Choose Device Lab targets or emulation profiles for this matrix." }, 400);
    if (await prisma.mobileDevice.count({ where: { workspaceId, id: { in: config.mobileDeviceIds } } }) !== new Set(config.mobileDeviceIds).size) return c.json({ error: "One or more mobile devices are invalid." }, 400);
    if (config.appBuildId && !await prisma.mobileAppBuild.findFirst({ where: { id: config.appBuildId, workspaceId } })) return c.json({ error: "Mobile app build is invalid." }, 400);
    await prisma.suite.update({
      where: { id },
      data: { executionConfig: JSON.stringify(config) },
    });
    return c.json({ id, config });
  },
);
