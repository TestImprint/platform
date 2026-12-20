import type { WorkspaceAddon } from "@prisma/client";
import { addonManifestSchema, MAX_ADDON_BYTES, reviewRulesFromAddons, type AddonManifest, type InstalledAddon, type RecorderRules, type ReviewRules } from "../lib/addons";
import { prisma } from "./db";

function readManifest(id: string, raw: string): AddonManifest | undefined {
  if (Buffer.byteLength(raw) > MAX_ADDON_BYTES) return undefined;
  try {
    const result = addonManifestSchema.safeParse(JSON.parse(raw));
    if (result.success && result.data.id === id) return result.data;
  } catch {
    // Corrupt or incompatible stored JSON must never supply recorder rules.
  }
  return undefined;
}

export function installedAddon(row: WorkspaceAddon): InstalledAddon {
  const manifest = readManifest(row.id, row.manifest);
  if (!manifest) throw new Error("Stored add-on manifest is invalid.");
  const previous = row.previousManifest && readManifest(row.id, row.previousManifest);
  return {
    manifest,
    enabled: row.enabled,
    previousVersion: previous ? previous.version : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Read all capabilities together so a recording uses one workspace snapshot. */
export async function activeRecorderAddons(workspaceId: string): Promise<{ recorderRules?: RecorderRules; reviewRules: ReviewRules }> {
  if (!workspaceId) return { reviewRules: {} };
  const active = await prisma.workspaceAddon.findMany({
    where: { workspaceId, enabled: true },
    select: { id: true, manifest: true },
  });
  let recorderRules: RecorderRules | undefined;
  const reviews = [];
  for (const row of active) {
    const manifest = readManifest(row.id, row.manifest);
    if (!manifest) continue;
    if ("recorder" in manifest) recorderRules = manifest.recorder;
    else reviews.push({ manifest, enabled: true });
  }
  return { recorderRules, reviewRules: reviewRulesFromAddons(reviews) };
}

export async function activeRecorderRules(workspaceId: string): Promise<RecorderRules | undefined> {
  return (await activeRecorderAddons(workspaceId)).recorderRules;
}
