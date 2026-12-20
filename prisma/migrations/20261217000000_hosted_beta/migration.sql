ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "HostedAuthChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "HostedAuthChallenge_email_purpose_createdAt_idx"
    ON "HostedAuthChallenge"("email", "purpose", "createdAt");

CREATE TABLE "HostedRunUsage" (
    "runId" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL,
    "deadlineAt" DATETIME NOT NULL,
    "finishedAt" DATETIME,
    "durationMs" INTEGER NOT NULL
);
CREATE INDEX "HostedRunUsage_workspaceId_startedAt_idx"
    ON "HostedRunUsage"("workspaceId", "startedAt");
CREATE INDEX "HostedRunUsage_workspaceId_finishedAt_deadlineAt_idx"
    ON "HostedRunUsage"("workspaceId", "finishedAt", "deadlineAt");
