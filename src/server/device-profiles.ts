import { createHash } from "node:crypto";
import { z } from "zod";
import { devices, type BrowserContextOptions } from "playwright";
import { HTTPException } from "hono/http-exception";
import type { Prisma } from "@prisma/client";

export const deviceConfigSchema = z.object({
  viewport: z.object({ width: z.number().int().min(240).max(3840), height: z.number().int().min(240).max(2160) }).strict().default({ width: 1280, height: 720 }),
  deviceScaleFactor: z.number().min(1).max(3).default(1),
  isMobile: z.boolean().default(false),
  hasTouch: z.boolean().default(false),
  userAgent: z.string().min(1).max(600).optional(),
  locale: z.string().min(2).max(50).refine((value) => { try { return Intl.getCanonicalLocales(value).length === 1; } catch { return false; } }, "Invalid locale.").default("en-US"),
  timezoneId: z.string().min(1).max(100).refine((value) => { try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; } }, "Invalid timezone.").default("UTC"),
  colorScheme: z.enum(["light", "dark", "no-preference"]).default("light"),
  reducedMotion: z.enum(["reduce", "no-preference"]).default("no-preference"),
}).strict();
export type DeviceConfig = z.infer<typeof deviceConfigSchema>;

export function contextOptions(config: string): BrowserContextOptions {
  return deviceConfigSchema.parse(JSON.parse(config));
}

export async function resolveDeviceProfile(client: Pick<Prisma.TransactionClient, "deviceProfile">, workspaceId: string, id?: string | null) {
  if (!id || id === "desktop") return { deviceProfileId: null, deviceProfileKey: "desktop", deviceConfig: JSON.stringify(deviceConfigSchema.parse({})) };
  const profile = await client.deviceProfile.findFirst({ where: { id, workspaceId } });
  if (!profile) throw new HTTPException(404, { message: "Device profile not found." });
  const config = deviceConfigSchema.parse(JSON.parse(profile.config));
  const hash = createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 12);
  return { deviceProfileId: profile.id, deviceProfileKey: `profile:${profile.id}:${hash}`, deviceConfig: JSON.stringify(config) };
}

export function devicePresets() {
  return ["Desktop Chrome", "iPhone 13", "Pixel 7", "iPad (gen 7)"].flatMap((name) => {
    const source = devices[name];
    if (!source) return [];
    return [{ name, config: deviceConfigSchema.parse({ userAgent: source.userAgent, deviceScaleFactor: source.deviceScaleFactor, isMobile: source.isMobile, hasTouch: source.hasTouch, viewport: { width: source.viewport.width, height: source.viewport.height } }) }];
  });
}
