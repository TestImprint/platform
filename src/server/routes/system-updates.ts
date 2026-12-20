import { randomUUID } from "node:crypto";
import { link, open, readdir, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { SystemUpdateRequest, SystemUpdateState, UpdateHostStatus } from "../../lib/system-updates";
import { auditRequestInfo, writeAuditEvent } from "../audit";
import { verifyInteractiveSession } from "../auth";
import { prisma } from "../db";
import { isHosted } from "../deployment";
import type { AppEnv } from "../middleware";
import { readUpdateFile, updateTag as tag, updateDigest as digest } from "../update-files";
import { updateFileExists, updateMaintenanceActive } from "../update-maintenance";
import { readJsonWithSchema } from "../validation";

const MAX_PACKAGE_BYTES = 8 * 1024 ** 3 - 1;
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const pin = { build: tag, sha256: digest };
const identity = { workspaceId: id, current: tag };
const commands = z.discriminatedUnion("action", [
  z.strictObject({ ...identity, action: z.literal("check") }),
  z.strictObject({ ...identity, action: z.literal("cancel"), jobId: z.uuid() }),
  z.strictObject({ ...identity, action: z.literal("preflight"), ...pin }),
  z.strictObject({
    ...identity, action: z.enum(["apply", "rollback"]), ...pin,
    confirm: z.literal(true), scheduledAt: z.iso.datetime().optional(),
  }),
]);
type Command = SystemUpdateRequest | { action: "upload"; workspaceId: string; current: string };

// Read only the public status fields. Never forward the underlying file verbatim.
const target = z.object({
  ...pin, notes: z.string(), compatible: z.boolean(), source: z.enum(["feed", "upload", "previous", "staged"]),
});
const job = z.object({
  id: z.uuid(), action: z.enum(["upload", "check", "preflight", "apply", "rollback", "cancel"]),
  phase: z.enum(["queued", "scheduled", "checking", "downloading", "verifying", "preflight",
    "backup", "migrating", "installing", "health", "succeeded", "failed", "cancelled", "recovery"]),
  build: tag.nullable(), message: z.string(), actorId: id, createdAt: timestamp, updatedAt: timestamp,
  scheduledAt: timestamp.nullable(),
});
const hostStatus = z.object({
  current: tag, previous: tag.nullable(), updatedAt: timestamp, feedEnabled: z.boolean(),
  checkedAt: timestamp.nullable(), checkError: z.string().nullable(),
  release: target.nullable(), rollback: target.nullable(), recoveryRequired: z.boolean(),
  preflight: z.object({
    ...pin, at: timestamp, passed: z.boolean(), migrationChange: z.boolean().nullable(), message: z.string(),
  }).nullable(),
  active: job.nullable(), history: z.array(job).max(30),
});

async function isOperator(c: Context<AppEnv>) {
  const userId = c.get("userId"), workspaceId = c.get("workspaceId");
  const designated = (process.env.TESTIMPRINT_UPDATE_OPERATORS ?? "").split(",").some(value => value.trim() === userId);
  if (!designated || c.get("workspaceRole") !== "owner") return false;
  return !!await prisma.workspaceMember.findFirst({
    where: { userId, workspaceId, role: "owner", workspace: { ownerId: userId } }, select: { userId: true },
  });
}

async function state(c: Context<AppEnv>): Promise<SystemUpdateState> {
  const root = process.env.TESTIMPRINT_UPDATE_DIR;
  const base = {
    workspaceId: c.get("workspaceId"), operator: await isOperator(c),
    current: tag.safeParse(process.env.TESTIMPRINT_BUILD).data ?? null,
    previous: tag.safeParse(process.env.TESTIMPRINT_PREVIOUS_BUILD).data ?? null,
  };
  if (!root || !base.operator) return { ...base, service: "disabled", host: null };
  try {
    const host = hostStatus.parse(await readUpdateFile(join(root, "status/status.json"), 1024 ** 2));
    const age = Date.now() - Date.parse(host.updatedAt);
    const busy = host.active && host.active.phase !== "scheduled";
    const fresh = age >= -120_000 && age <= (busy ? 7_200_000 : 120_000) && host.current === base.current;
    return { ...base, service: fresh ? "ready" : "stale", host, previous: host.previous };
  } catch {
    return { ...base, service: "unavailable", host: null };
  }
}

function conflict(message: string): never {
  throw new HTTPException(409, { message });
}

function validate(command: Command, host: UpdateHostStatus) {
  if (host.recoveryRequired || host.active?.phase === "recovery") conflict("The appliance requires operator recovery.");
  if (command.action === "cancel") {
    if (host.active?.phase !== "scheduled" || command.jobId !== host.active.id) conflict("The schedule changed. Refresh and try again.");
    return;
  }
  if (host.active) conflict("An appliance update job is already active.");
  if (command.action === "upload") return;
  if (command.action === "check") {
    if (!host.feedEnabled) conflict("No release feed is configured.");
    return;
  }
  const matches = (value: { build: string; sha256: string } | null) =>
    value?.build === command.build && value.sha256 === command.sha256;
  const release = command.action !== "rollback" && host.release?.compatible && matches(host.release);
  const rollback = command.action !== "apply" && host.rollback?.compatible &&
    host.previous === command.build && matches(host.rollback);
  if (command.build === host.current || !(release || rollback)) conflict("The update target changed or is incompatible.");
  if (command.action === "preflight") return;
  if (!host.preflight?.passed || !matches(host.preflight)) conflict("Run a successful preflight for this exact build first.");
  if (command.scheduledAt) {
    const delay = Date.parse(command.scheduledAt) - Date.now();
    if (delay <= 0 || delay > 30 * 86400_000) throw new HTTPException(400, { message: "Choose a future time within 30 days." });
  }
}

async function upload(c: Context<AppEnv>, file: string) {
  const length = c.req.header("Content-Length");
  const expected = length === undefined ? undefined : Number(length);
  const body = c.req.raw.body;
  if (expected !== undefined && expected > MAX_PACKAGE_BYTES) throw new HTTPException(413, { message: "Update package exceeds the size limit." });
  if (!body || (length !== undefined && (!/^\d+$/.test(length) || !expected))) {
    throw new HTTPException(400, { message: "Specify a non-empty update package." });
  }
  const handle = await open(file, "wx", 0o600);
  const reader = body.getReader();
  try {
    let received = 0, nextCheck = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (received + value.byteLength > MAX_PACKAGE_BYTES) throw new HTTPException(413, { message: "Update package exceeds the size limit." });
      if (expected !== undefined && received + value.byteLength > expected) throw new HTTPException(400, { message: "Invalid package length." });
      if (received + value.byteLength >= nextCheck) {
        const { bavail, blocks, bsize } = await statfs(file);
        const reserve = Math.max(2 * 1024 ** 3, blocks * bsize / 10);
        const available = bavail * bsize - reserve;
        if (available < (expected === undefined ? value.byteLength : expected - received)) {
          throw new HTTPException(507, { message: "Insufficient disk space to receive an update safely." });
        }
        nextCheck = received + Math.min(available, 16 * 1024 ** 2);
      }
      await handle.writeFile(value);
      received += value.byteLength;
    }
    if (!received || (expected !== undefined && expected !== received) || c.req.raw.signal.aborted) {
      throw new HTTPException(400, { message: "Incomplete update package." });
    }
    await handle.sync();
  } finally {
    void reader.cancel().catch(() => {});
    await handle.close();
  }
}

async function ready(c: Context<AppEnv>, root: string, command: Command) {
  if (await updateFileExists(join(root, "inbox/job.json"))) conflict("An update request is waiting for the appliance.");
  const { service, host, workspaceId } = await state(c);
  if (service !== "ready" || !host || await updateMaintenanceActive()) {
    throw new HTTPException(503, { message: "The update service is not ready. Refresh and check the appliance." });
  }
  if (workspaceId !== command.workspaceId || command.current !== host.current) conflict("Workspace or installed build changed. Refresh before continuing.");
  validate(command, host);
}

// A supported appliance runs one server. Reserve the upload slot before reading
// bytes and publish a fully written job with link() so no request can replace it.
let writing = false;
async function submit(c: Context<AppEnv>, command: Command) {
  const root = process.env.TESTIMPRINT_UPDATE_DIR;
  if (!root) throw new HTTPException(503, { message: "The update service is disabled." });
  if (writing) conflict("Another update request is in progress.");
  const inbox = join(root, "inbox");
  const id = randomUUID(), actorId = c.get("userId"), workspaceId = c.get("workspaceId");
  const file = join(inbox, id + ".tiupdate"), temp = join(inbox, id + ".tmp");
  let published = false;
  writing = true;
  try {
    await ready(c, root, command);
    if (command.action === "upload") {
      // A previous process may have stopped mid-stream. No job is pending or active.
      for (const name of await readdir(inbox)) {
        if (/^[a-f0-9-]{36}\.(tiupdate|tmp)$/.test(name)) await unlink(join(inbox, name));
      }
      await upload(c, file);
      // Session expiry, ownership changes and maintenance can race a long upload.
      if (!(await verifyInteractiveSession(c))) {
        throw new HTTPException(403, { message: "Sign in as a workspace owner to upload updates." });
      }
      await ready(c, root, command);
    }
    const data = JSON.stringify({ ...command, id, actorId, createdAt: new Date().toISOString() });
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally { await handle.close(); }
    // Record intent durably before the host can act, including the exact pin
    // and maintenance window. The host records execution separately.
    await writeAuditEvent({
      workspaceId, actorId, action: "appliance.update.requested", targetType: "system-update", targetId: id,
      metadata: { ...command }, ...auditRequestInfo(c),
    });
    c.set("auditRecorded", true);
    await link(temp, join(inbox, "job.json"));
    published = true;
    return c.json({ id }, 202);
  } finally {
    await unlink(temp).catch(() => {});
    if (!published && command.action === "upload") await unlink(file).catch(() => {});
    writing = false;
  }
}

export const systemUpdateRoutes = new Hono<AppEnv>();
systemUpdateRoutes.use("*", async (c, next) => {
  const session = await verifyInteractiveSession(c);
  if (isHosted() || !session || session.userId !== c.get("userId") ||
      (session.workspaceId && session.workspaceId !== c.get("workspaceId"))) {
    throw new HTTPException(403, { message: "Sign in to this workspace to access appliance updates." });
  }
  if (c.req.method === "POST") {
    if (!(await isOperator(c))) throw new HTTPException(403, { message: "Only designated appliance operators can manage updates." });
    const expected = new URL(process.env.PUBLIC_APP_URL || c.req.url).origin;
    const site = c.req.header("Sec-Fetch-Site");
    if (expected === "null" || c.req.header("Origin") !== expected || (site && site !== "same-origin")) {
      throw new HTTPException(403, { message: "Use the appliance's configured origin." });
    }
  }
  return next();
});
systemUpdateRoutes.get("/", async c => c.json(await state(c)));
systemUpdateRoutes.post("/jobs", async c => {
  if (new URL(c.req.url).search) throw new HTTPException(400, { message: "Request parameters belong in the JSON body." });
  if (c.req.header("Content-Type")?.split(";")[0].trim() !== "application/json") {
    throw new HTTPException(415, { message: "Submit a JSON update request." });
  }
  return submit(c, await readJsonWithSchema(c, commands));
});
systemUpdateRoutes.post("/upload", async c => {
  if (c.req.header("Content-Type") !== "application/octet-stream" || c.req.header("Content-Encoding")) {
    throw new HTTPException(415, { message: "Upload a raw .tiupdate package." });
  }
  const params = new URL(c.req.url).searchParams;
  const query = z.strictObject(identity).safeParse(Object.fromEntries(params));
  if (params.size !== 2 || !query.success) throw new HTTPException(400, { message: "Supply the workspace and current build." });
  return submit(c, { ...query.data, action: "upload" });
});
