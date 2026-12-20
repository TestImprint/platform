-- CreateTable
CREATE TABLE "StudioCommand" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "claimToken" TEXT,
    "claimedAt" DATETIME,
    "completedAt" DATETIME,
    "result" TEXT,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StudioCommand_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StudioCommand_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DeviceSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeviceSetupReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "privateLocationId" TEXT NOT NULL,
    "requestedById" TEXT,
    "requestedAt" DATETIME,
    "claimToken" TEXT,
    "claimedAt" DATETIME,
    "report" TEXT NOT NULL DEFAULT '{}',
    "reportedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DeviceSetupReport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceSetupReport_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DataFactory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "definition" TEXT NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DataFactory_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AccountPool" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "resetActions" TEXT NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AccountPool_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TestAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "poolId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "encryptedVariables" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "state" TEXT NOT NULL DEFAULT 'ready',
    "leaseToken" TEXT,
    "leaseRunId" TEXT,
    "leaseExpiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestAccount_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "AccountPool" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SessionProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "encryptedStorageState" TEXT NOT NULL,
    "origins" TEXT NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastVerifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SessionProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RunDataLease" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "expiresAt" DATETIME NOT NULL,
    "privateLocationId" TEXT,
    "encryptedContext" TEXT NOT NULL,
    "setupActions" TEXT NOT NULL DEFAULT '[]',
    "cleanupActions" TEXT NOT NULL DEFAULT '[]',
    "ledger" TEXT NOT NULL DEFAULT '{}',
    "cleanupAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextCleanupAt" DATETIME,
    "cleanupClaimToken" TEXT,
    "cleanupClaimExpiresAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RunDataLease_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RunDataLease_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ImpactRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "suiteId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "pathPattern" TEXT NOT NULL,
    "moduleName" TEXT,
    "flowIds" TEXT NOT NULL DEFAULT '[]',
    "mandatorySmoke" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ImpactRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImpactRule_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Add studio state without rebuilding existing device session rows.
ALTER TABLE "DeviceSession" ADD COLUMN "studioTarget" TEXT;
ALTER TABLE "DeviceSession" ADD COLUMN "studioState" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "DeviceSession" ADD COLUMN "studioUpdatedAt" DATETIME;

-- CreateIndex
CREATE INDEX "StudioCommand_status_createdAt_idx" ON "StudioCommand"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StudioCommand_sessionId_requestId_key" ON "StudioCommand"("sessionId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "StudioCommand_sessionId_sequence_key" ON "StudioCommand"("sessionId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceSetupReport_privateLocationId_key" ON "DeviceSetupReport"("privateLocationId");

-- CreateIndex
CREATE UNIQUE INDEX "DataFactory_workspaceId_name_key" ON "DataFactory"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "AccountPool_workspaceId_name_key" ON "AccountPool"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "TestAccount_workspaceId_state_leaseExpiresAt_idx" ON "TestAccount"("workspaceId", "state", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "TestAccount_leaseRunId_idx" ON "TestAccount"("leaseRunId");

-- CreateIndex
CREATE UNIQUE INDEX "TestAccount_poolId_name_key" ON "TestAccount"("poolId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "SessionProfile_workspaceId_name_key" ON "SessionProfile"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "RunDataLease_runId_key" ON "RunDataLease"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "RunDataLease_token_key" ON "RunDataLease"("token");

-- CreateIndex
CREATE INDEX "RunDataLease_status_expiresAt_idx" ON "RunDataLease"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "RunDataLease_privateLocationId_status_nextCleanupAt_idx" ON "RunDataLease"("privateLocationId", "status", "nextCleanupAt");

-- CreateIndex
CREATE INDEX "ImpactRule_workspaceId_suiteId_idx" ON "ImpactRule"("workspaceId", "suiteId");
