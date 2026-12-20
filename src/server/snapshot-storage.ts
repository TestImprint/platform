/**
 * Filesystem-backed storage for rrweb event-stream blobs.
 *
 * Each flow has at most one snapshot. The blob is gzipped on disk and the
 * path is stored on the FlowSnapshot row. Filesystem (vs blob storage) is the
 * right v1 choice because it works out-of-the-box on a single host; we can
 * swap behind this module's interface to S3 / R2 later without touching the
 * rest of the server.
 *
 * Layout: {SNAPSHOT_DIR}/{workspaceId}/{flowId}.rrweb.gz
 */

import { join } from "node:path";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import { createArtifactStore } from "./artifact-storage";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const SNAPSHOT_DIR =
  process.env.SNAPSHOT_DIR || join(process.cwd(), "var", "snapshots");
const snapshotStore = createArtifactStore({
  namespace: "snapshots",
  localRoot: SNAPSHOT_DIR,
  localReference: "absolute",
});

// Cap individual snapshots to prevent runaway storage. 32 MB compressed is
// roughly an hour of moderately-active recording — well past anything a
// realistic test flow needs.
export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

export type SnapshotWriteResult = {
  blobPath: string;
  byteSize: number;
  compressedSize: number;
  provider: "local" | "s3";
  key: string;
  checksum: string;
};

export async function writeSnapshot(
  workspaceId: string,
  flowId: string,
  rawJson: string,
): Promise<SnapshotWriteResult> {
  const byteSize = Buffer.byteLength(rawJson, "utf8");
  if (byteSize > MAX_SNAPSHOT_BYTES) {
    throw new Error(
      `Snapshot exceeds ${MAX_SNAPSHOT_BYTES} bytes (received ${byteSize}).`,
    );
  }
  const compressed = await gzipAsync(rawJson);
  const stored = await snapshotStore.put(
    join(workspaceId, `${flowId}.rrweb.gz`),
    compressed,
    "application/gzip",
  );
  return {
    blobPath: stored.reference,
    byteSize,
    compressedSize: stored.byteSize,
    provider: stored.provider,
    key: stored.key,
    checksum: stored.checksum,
  };
}

export async function readSnapshot(blobPath: string): Promise<string> {
  const compressed = await snapshotStore.get(blobPath);
  const buf = await gunzipAsync(compressed);
  return buf.toString("utf8");
}

export async function deleteSnapshot(blobPath: string): Promise<void> {
  await snapshotStore.delete(blobPath);
}

export const getSnapshotDownloadUrl = snapshotStore.signedDownloadUrl;
