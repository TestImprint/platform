import { deleteRunArtifacts } from "./screenshot-storage";
import { deleteSnapshot } from "./snapshot-storage";

export type FlowArtifactManifest = {
  snapshot: { blobPath: string } | null;
  runs: Array<{ id: string }>;
};

export async function deleteFlowArtifacts(
  workspaceId: string,
  manifest: FlowArtifactManifest,
): Promise<void> {
  const cleanup = manifest.runs.map((run) => deleteRunArtifacts(workspaceId, run.id));
  if (manifest.snapshot) cleanup.push(deleteSnapshot(manifest.snapshot.blobPath));
  await Promise.allSettled(cleanup);
}
