// Host status and the fixed set of commands the application may request.
export type UpdateTarget = {
  build: string;
  sha256: string; // images.tar.gz
  notes: string;
  source: "feed" | "upload" | "previous" | "staged";
  compatible: boolean; // false blocks image-only rollback
};

export type UpdateAction = "upload" | "check" | "preflight" | "apply" | "rollback" | "cancel";

export type SystemUpdateCommand =
  | { action: "check" }
  | { action: "cancel"; jobId: string }
  | { action: "preflight"; build: string; sha256: string }
  | { action: "apply" | "rollback"; build: string; sha256: string; confirm: true; scheduledAt?: string };

export type SystemUpdateRequest = SystemUpdateCommand & { workspaceId: string; current: string };

export type UpdateJob = {
  id: string;
  action: UpdateAction;
  build: string | null;
  phase: "queued" | "scheduled" | "checking" | "downloading" | "verifying" | "preflight" |
    "backup" | "migrating" | "installing" | "health" | "succeeded" | "failed" | "cancelled" | "recovery";
  message: string;
  actorId: string;
  createdAt: string;
  updatedAt: string;
  scheduledAt: string | null;
};

export type UpdateHostStatus = {
  current: string;
  previous: string | null;
  updatedAt: string;
  feedEnabled: boolean;
  checkedAt: string | null;
  checkError: string | null;
  release: UpdateTarget | null;
  rollback: UpdateTarget | null;
  preflight: {
    build: string;
    sha256: string;
    at: string;
    passed: boolean;
    migrationChange: boolean | null;
    message: string;
  } | null;
  active: UpdateJob | null;
  history: UpdateJob[];
  recoveryRequired: boolean;
};

export type SystemUpdateState = {
  workspaceId: string;
  current: string | null;
  previous: string | null;
  operator: boolean;
  service: "disabled" | "unavailable" | "ready" | "stale";
  host: UpdateHostStatus | null;
};
