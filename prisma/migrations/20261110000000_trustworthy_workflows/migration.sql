ALTER TABLE "Run" ADD COLUMN "qualityFinalizedAt" DATETIME;
ALTER TABLE "Run" ADD COLUMN "workerClaimToken" TEXT;
ALTER TABLE "Run" ADD COLUMN "workerClaimedAt" DATETIME;
ALTER TABLE "Run" ADD COLUMN "workerHeartbeatAt" DATETIME;
ALTER TABLE "Run" ADD COLUMN "workerLeaseExpiresAt" DATETIME;
ALTER TABLE "Run" ADD COLUMN "dispatchAttempts" INTEGER NOT NULL DEFAULT 0;
UPDATE "Run" SET "qualityFinalizedAt" = COALESCE("finishedAt", "createdAt")
WHERE "status" IN ('passed', 'failed', 'error');
CREATE INDEX "Run_executionMode_status_workerLeaseExpiresAt_idx" ON "Run"("executionMode", "status", "workerLeaseExpiresAt");
CREATE INDEX "Run_workerClaimToken_idx" ON "Run"("workerClaimToken");

ALTER TABLE "Integration" ADD COLUMN "config" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "FailureCluster" ADD COLUMN "assigneeId" TEXT;
ALTER TABLE "FailureCluster" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'medium';
ALTER TABLE "FailureCluster" ADD COLUMN "issueUrl" TEXT;
ALTER TABLE "FailureCluster" ADD COLUMN "notes" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FailureCluster" ADD COLUMN "resolutionRunId" TEXT;
ALTER TABLE "FailureCluster" ADD COLUMN "resolutionEvidence" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "FailureCluster" ADD COLUMN "resolvedAt" DATETIME;
ALTER TABLE "FailureCluster" ADD COLUMN "reopenedAt" DATETIME;

CREATE TABLE "ActivationEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ActivationEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ActivationEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ActivationEvent_workspaceId_userId_name_key" ON "ActivationEvent"("workspaceId", "userId", "name");
CREATE INDEX "ActivationEvent_workspaceId_createdAt_idx" ON "ActivationEvent"("workspaceId", "createdAt");

CREATE TABLE "GithubWebhookDelivery" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "event" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'processing',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" DATETIME,
  "error" TEXT
);
