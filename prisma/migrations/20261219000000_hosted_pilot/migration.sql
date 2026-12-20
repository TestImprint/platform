CREATE TABLE "HostedBetaDecision" (
  "email" TEXT NOT NULL PRIMARY KEY,
  "status" TEXT NOT NULL,
  "decidedBy" TEXT NOT NULL,
  "decidedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notifiedAt" DATETIME,
  "attemptedAt" DATETIME
);
CREATE TABLE "HostedPilotControl" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "updatedBy" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "HostedAiUsage" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "HostedAiUsage_createdAt_idx" ON "HostedAiUsage"("createdAt");
CREATE INDEX "HostedAiUsage_workspaceId_createdAt_idx" ON "HostedAiUsage"("workspaceId","createdAt");
