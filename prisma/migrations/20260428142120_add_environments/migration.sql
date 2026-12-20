-- CreateTable
CREATE TABLE "Environment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Environment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EnvironmentVariable" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "environmentId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "isSecret" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "EnvironmentVariable_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Run" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "targetUrl" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'staging',
    "browser" TEXT NOT NULL DEFAULT 'chromium',
    "triggerSource" TEXT NOT NULL DEFAULT 'manual',
    "executionMode" TEXT NOT NULL DEFAULT 'cloud',
    "alertWebhookUrl" TEXT,
    "duration" INTEGER,
    "suiteId" TEXT,
    "suiteScheduleId" TEXT,
    "privateLocationId" TEXT,
    "flowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "environmentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "Run_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_suiteScheduleId_fkey" FOREIGN KEY ("suiteScheduleId") REFERENCES "SuiteSchedule" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Run" ("alertWebhookUrl", "browser", "createdAt", "duration", "environment", "executionMode", "finishedAt", "flowId", "id", "privateLocationId", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "workspaceId") SELECT "alertWebhookUrl", "browser", "createdAt", "duration", "environment", "executionMode", "finishedAt", "flowId", "id", "privateLocationId", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "workspaceId" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
CREATE INDEX "Run_executionMode_privateLocationId_status_createdAt_idx" ON "Run"("executionMode", "privateLocationId", "status", "createdAt");
CREATE INDEX "Run_workspaceId_createdAt_idx" ON "Run"("workspaceId", "createdAt");
CREATE TABLE "new_SuiteSchedule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "targetUrl" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'staging',
    "browser" TEXT NOT NULL DEFAULT 'chromium',
    "intervalMinutes" INTEGER NOT NULL,
    "nextRunAt" DATETIME NOT NULL,
    "lastRunAt" DATETIME,
    "webhookUrl" TEXT,
    "suiteId" TEXT NOT NULL,
    "privateLocationId" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "environmentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SuiteSchedule_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_SuiteSchedule" ("active", "browser", "createdAt", "environment", "id", "intervalMinutes", "lastRunAt", "name", "nextRunAt", "privateLocationId", "suiteId", "targetUrl", "updatedAt", "userId", "webhookUrl", "workspaceId") SELECT "active", "browser", "createdAt", "environment", "id", "intervalMinutes", "lastRunAt", "name", "nextRunAt", "privateLocationId", "suiteId", "targetUrl", "updatedAt", "userId", "webhookUrl", "workspaceId" FROM "SuiteSchedule";
DROP TABLE "SuiteSchedule";
ALTER TABLE "new_SuiteSchedule" RENAME TO "SuiteSchedule";
CREATE INDEX "SuiteSchedule_active_nextRunAt_idx" ON "SuiteSchedule"("active", "nextRunAt");
CREATE INDEX "SuiteSchedule_workspaceId_idx" ON "SuiteSchedule"("workspaceId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Environment_workspaceId_idx" ON "Environment"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Environment_workspaceId_name_key" ON "Environment"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "EnvironmentVariable_environmentId_idx" ON "EnvironmentVariable"("environmentId");

-- CreateIndex
CREATE UNIQUE INDEX "EnvironmentVariable_environmentId_key_key" ON "EnvironmentVariable"("environmentId", "key");
