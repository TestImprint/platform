import { createHmac } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { securityTargetConfigHash } from "../lib/security-network-scan";
import { getAuthSecret } from "./config";

// The UI echoes this workspace-specific revision. Never expose the internal
// fingerprint of the operator's pinned addresses or accept it as authorization.
export const targetRevision = z.string().regex(/^[0-9a-f]{64}$/).optional();

export function revisionForTarget(workspaceId: string, hash: string) {
  return createHmac("sha256", getAuthSecret())
    .update(JSON.stringify(["security-target-v1", workspaceId, hash])).digest("hex");
}

export function approvedHash(workspaceId: string, id: string, expectedRevision?: string) {
  const hash = securityTargetConfigHash(workspaceId, id);
  if (!hash) throw new HTTPException(404, { message: "Network scan target is not configured for this workspace." });
  if (expectedRevision !== undefined && expectedRevision !== revisionForTarget(workspaceId, hash)) {
    throw new HTTPException(409, { message: "Target configuration changed. Refresh and confirm the target again." });
  }
  return hash;
}
