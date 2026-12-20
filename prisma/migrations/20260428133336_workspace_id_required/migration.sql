/*
  Warnings:

  - Made the column `workspaceId` on table `ApiKey` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `Flow` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `HealSuggestion` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `Integration` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `PrivateLocation` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `Run` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `Suite` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `SuiteSchedule` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `TestCase` required. This step will fail if there are existing NULL values in that column.
  - Made the column `workspaceId` on table `TestCaseResult` required. This step will fail if there are existing NULL values in that column.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ApiKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "lastUsedAt" DATETIME,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApiKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ApiKey_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ApiKey" ("createdAt", "id", "lastUsedAt", "name", "prefix", "tokenHash", "userId", "workspaceId") SELECT "createdAt", "id", "lastUsedAt", "name", "prefix", "tokenHash", "userId", "workspaceId" FROM "ApiKey";
DROP TABLE "ApiKey";
ALTER TABLE "new_ApiKey" RENAME TO "ApiKey";
CREATE UNIQUE INDEX "ApiKey_tokenHash_key" ON "ApiKey"("tokenHash");
CREATE INDEX "ApiKey_userId_idx" ON "ApiKey"("userId");
CREATE INDEX "ApiKey_workspaceId_idx" ON "ApiKey"("workspaceId");
CREATE TABLE "new_Flow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'web',
    "steps" TEXT NOT NULL,
    "stepCount" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Flow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Flow_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Flow" ("createdAt", "id", "name", "source", "stepCount", "steps", "updatedAt", "userId", "workspaceId") SELECT "createdAt", "id", "name", "source", "stepCount", "steps", "updatedAt", "userId", "workspaceId" FROM "Flow";
DROP TABLE "Flow";
ALTER TABLE "new_Flow" RENAME TO "Flow";
CREATE INDEX "Flow_workspaceId_idx" ON "Flow"("workspaceId");
CREATE TABLE "new_HealSuggestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "stepId" TEXT NOT NULL,
    "originalSelector" TEXT NOT NULL,
    "suggestedSelector" TEXT NOT NULL,
    "confidence" REAL NOT NULL,
    "reasoning" TEXT NOT NULL,
    "domSnapshot" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewedAt" DATETIME,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HealSuggestion_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HealSuggestion_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HealSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HealSuggestion_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_HealSuggestion" ("confidence", "createdAt", "domSnapshot", "flowId", "id", "originalSelector", "reasoning", "reviewedAt", "runId", "status", "stepId", "stepIndex", "suggestedSelector", "userId", "workspaceId") SELECT "confidence", "createdAt", "domSnapshot", "flowId", "id", "originalSelector", "reasoning", "reviewedAt", "runId", "status", "stepId", "stepIndex", "suggestedSelector", "userId", "workspaceId" FROM "HealSuggestion";
DROP TABLE "HealSuggestion";
ALTER TABLE "new_HealSuggestion" RENAME TO "HealSuggestion";
CREATE INDEX "HealSuggestion_workspaceId_idx" ON "HealSuggestion"("workspaceId");
CREATE TABLE "new_Integration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'generic',
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastDeliveryAt" DATETIME,
    "lastDeliveryStatus" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Integration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Integration_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Integration" ("createdAt", "enabled", "events", "id", "lastDeliveryAt", "lastDeliveryStatus", "name", "secret", "type", "updatedAt", "url", "userId", "workspaceId") SELECT "createdAt", "enabled", "events", "id", "lastDeliveryAt", "lastDeliveryStatus", "name", "secret", "type", "updatedAt", "url", "userId", "workspaceId" FROM "Integration";
DROP TABLE "Integration";
ALTER TABLE "new_Integration" RENAME TO "Integration";
CREATE INDEX "Integration_userId_idx" ON "Integration"("userId");
CREATE INDEX "Integration_workspaceId_idx" ON "Integration"("workspaceId");
CREATE INDEX "Integration_enabled_idx" ON "Integration"("enabled");
CREATE TABLE "new_PrivateLocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "enrollmentTokenHash" TEXT NOT NULL,
    "connectorTokenHash" TEXT,
    "connectorName" TEXT,
    "lastSeenAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'offline',
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PrivateLocation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PrivateLocation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_PrivateLocation" ("active", "connectorName", "connectorTokenHash", "createdAt", "enrollmentTokenHash", "id", "lastSeenAt", "name", "status", "updatedAt", "userId", "workspaceId") SELECT "active", "connectorName", "connectorTokenHash", "createdAt", "enrollmentTokenHash", "id", "lastSeenAt", "name", "status", "updatedAt", "userId", "workspaceId" FROM "PrivateLocation";
DROP TABLE "PrivateLocation";
ALTER TABLE "new_PrivateLocation" RENAME TO "PrivateLocation";
CREATE INDEX "PrivateLocation_workspaceId_idx" ON "PrivateLocation"("workspaceId");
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "Run_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_suiteScheduleId_fkey" FOREIGN KEY ("suiteScheduleId") REFERENCES "SuiteSchedule" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Run" ("alertWebhookUrl", "browser", "createdAt", "duration", "environment", "executionMode", "finishedAt", "flowId", "id", "privateLocationId", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "workspaceId") SELECT "alertWebhookUrl", "browser", "createdAt", "duration", "environment", "executionMode", "finishedAt", "flowId", "id", "privateLocationId", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "workspaceId" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
CREATE INDEX "Run_executionMode_privateLocationId_status_createdAt_idx" ON "Run"("executionMode", "privateLocationId", "status", "createdAt");
CREATE INDEX "Run_workspaceId_createdAt_idx" ON "Run"("workspaceId", "createdAt");
CREATE TABLE "new_Suite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Suite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Suite_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Suite" ("createdAt", "description", "id", "name", "updatedAt", "userId", "workspaceId") SELECT "createdAt", "description", "id", "name", "updatedAt", "userId", "workspaceId" FROM "Suite";
DROP TABLE "Suite";
ALTER TABLE "new_Suite" RENAME TO "Suite";
CREATE INDEX "Suite_workspaceId_idx" ON "Suite"("workspaceId");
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SuiteSchedule_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SuiteSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SuiteSchedule" ("active", "browser", "createdAt", "environment", "id", "intervalMinutes", "lastRunAt", "name", "nextRunAt", "privateLocationId", "suiteId", "targetUrl", "updatedAt", "userId", "webhookUrl", "workspaceId") SELECT "active", "browser", "createdAt", "environment", "id", "intervalMinutes", "lastRunAt", "name", "nextRunAt", "privateLocationId", "suiteId", "targetUrl", "updatedAt", "userId", "webhookUrl", "workspaceId" FROM "SuiteSchedule";
DROP TABLE "SuiteSchedule";
ALTER TABLE "new_SuiteSchedule" RENAME TO "SuiteSchedule";
CREATE INDEX "SuiteSchedule_active_nextRunAt_idx" ON "SuiteSchedule"("active", "nextRunAt");
CREATE INDEX "SuiteSchedule_workspaceId_idx" ON "SuiteSchedule"("workspaceId");
CREATE TABLE "new_TestCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "tags" TEXT NOT NULL DEFAULT '[]',
    "flowId" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestCase_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "TestCase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestCase_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_TestCase" ("createdAt", "description", "flowId", "id", "priority", "status", "tags", "title", "updatedAt", "userId", "workspaceId") SELECT "createdAt", "description", "flowId", "id", "priority", "status", "tags", "title", "updatedAt", "userId", "workspaceId" FROM "TestCase";
DROP TABLE "TestCase";
ALTER TABLE "new_TestCase" RENAME TO "TestCase";
CREATE INDEX "TestCase_workspaceId_idx" ON "TestCase"("workspaceId");
CREATE TABLE "new_TestCaseResult" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "testCaseId" TEXT NOT NULL,
    "runId" TEXT,
    "status" TEXT NOT NULL,
    "notes" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TestCaseResult_testCaseId_fkey" FOREIGN KEY ("testCaseId") REFERENCES "TestCase" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestCaseResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "TestCaseResult_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestCaseResult_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_TestCaseResult" ("createdAt", "id", "notes", "runId", "status", "testCaseId", "userId", "workspaceId") SELECT "createdAt", "id", "notes", "runId", "status", "testCaseId", "userId", "workspaceId" FROM "TestCaseResult";
DROP TABLE "TestCaseResult";
ALTER TABLE "new_TestCaseResult" RENAME TO "TestCaseResult";
CREATE INDEX "TestCaseResult_workspaceId_idx" ON "TestCaseResult"("workspaceId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
