-- CreateTable
CREATE TABLE "QualityPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "retryLimit" INTEGER NOT NULL DEFAULT 1,
    "retryOnlyFlaky" BOOLEAN NOT NULL DEFAULT true,
    "flakeThreshold" REAL NOT NULL DEFAULT 0.2,
    "autoQuarantine" BOOLEAN NOT NULL DEFAULT false,
    "visualThreshold" REAL NOT NULL DEFAULT 0.01,
    "requireVisualApproval" BOOLEAN NOT NULL DEFAULT true,
    "accessibilityEnabled" BOOLEAN NOT NULL DEFAULT false,
    "accessibilityStandard" TEXT NOT NULL DEFAULT 'wcag2aa',
    "performanceEnabled" BOOLEAN NOT NULL DEFAULT false,
    "performanceBudgets" TEXT NOT NULL DEFAULT '{}',
    "retentionDays" INTEGER NOT NULL DEFAULT 90,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "QualityPolicy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "actorId" TEXT,
    "actorEmail" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "metadata" TEXT NOT NULL DEFAULT '{}',
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VisualBaseline" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "environment" TEXT NOT NULL DEFAULT '*',
    "browser" TEXT NOT NULL DEFAULT 'chromium',
    "artifactPath" TEXT NOT NULL,
    "ignoreRegions" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'approved',
    "approvedById" TEXT,
    "approvedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "VisualBaseline_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "VisualBaseline_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FailureCluster" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'unknown',
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FailureCluster_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FlowFragment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "steps" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "FlowFragment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TestDataSet" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "columns" TEXT NOT NULL DEFAULT '[]',
    "rows" TEXT NOT NULL DEFAULT '[]',
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestDataSet_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "NotificationPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "eventNames" TEXT NOT NULL DEFAULT '[]',
    "statuses" TEXT NOT NULL DEFAULT '[]',
    "environments" TEXT NOT NULL DEFAULT '[]',
    "branches" TEXT NOT NULL DEFAULT '[]',
    "integrationIds" TEXT NOT NULL DEFAULT '[]',
    "minimumSeverity" TEXT NOT NULL DEFAULT 'normal',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "NotificationPolicy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SsoConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enforce" BOOLEAN NOT NULL DEFAULT false,
    "domains" TEXT NOT NULL DEFAULT '[]',
    "issuerUrl" TEXT,
    "clientId" TEXT,
    "clientSecretEncrypted" TEXT,
    "metadataUrl" TEXT,
    "entryPoint" TEXT,
    "certificate" TEXT,
    "scimTokenHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SsoConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Artifact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "runId" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'local',
    "key" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT,
    "metadata" TEXT NOT NULL DEFAULT '{}',
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Artifact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Artifact_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ApiKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "scopes" TEXT NOT NULL DEFAULT '["*"]',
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
    "setupSteps" TEXT NOT NULL DEFAULT '[]',
    "teardownSteps" TEXT NOT NULL DEFAULT '[]',
    "fragmentIds" TEXT NOT NULL DEFAULT '[]',
    "dependencies" TEXT NOT NULL DEFAULT '[]',
    "networkMocks" TEXT NOT NULL DEFAULT '[]',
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
CREATE TABLE "new_PrivateLocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "enrollmentTokenHash" TEXT NOT NULL,
    "connectorTokenHash" TEXT,
    "connectorName" TEXT,
    "lastSeenAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'offline',
    "capabilities" TEXT NOT NULL DEFAULT '[]',
    "version" TEXT,
    "maxConcurrency" INTEGER NOT NULL DEFAULT 1,
    "currentJobs" INTEGER NOT NULL DEFAULT 0,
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
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "maxAttempts" INTEGER NOT NULL DEFAULT 1,
    "retryOfId" TEXT,
    "matrixKey" TEXT,
    "parameters" TEXT NOT NULL DEFAULT '{}',
    "metrics" TEXT NOT NULL DEFAULT '{}',
    "accessibility" TEXT NOT NULL DEFAULT '{}',
    "quarantined" BOOLEAN NOT NULL DEFAULT false,
    "failureSignature" TEXT,
    "visualReviewStatus" TEXT NOT NULL DEFAULT 'not_required',
    "suiteId" TEXT,
    "suiteScheduleId" TEXT,
    "privateLocationId" TEXT,
    "flowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "environmentId" TEXT,
    "commitSha" TEXT,
    "repoSlug" TEXT,
    "failureClusterId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "Run_retryOfId_fkey" FOREIGN KEY ("retryOfId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_suiteScheduleId_fkey" FOREIGN KEY ("suiteScheduleId") REFERENCES "SuiteSchedule" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_failureClusterId_fkey" FOREIGN KEY ("failureClusterId") REFERENCES "FailureCluster" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Run" ("alertWebhookUrl", "browser", "commitSha", "createdAt", "duration", "environment", "environmentId", "executionMode", "finishedAt", "flowId", "id", "privateLocationId", "repoSlug", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "workspaceId") SELECT "alertWebhookUrl", "browser", "commitSha", "createdAt", "duration", "environment", "environmentId", "executionMode", "finishedAt", "flowId", "id", "privateLocationId", "repoSlug", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "workspaceId" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
CREATE INDEX "Run_executionMode_privateLocationId_status_createdAt_idx" ON "Run"("executionMode", "privateLocationId", "status", "createdAt");
CREATE INDEX "Run_workspaceId_createdAt_idx" ON "Run"("workspaceId", "createdAt");
CREATE INDEX "Run_workspaceId_failureSignature_idx" ON "Run"("workspaceId", "failureSignature");
CREATE INDEX "Run_retryOfId_idx" ON "Run"("retryOfId");
CREATE TABLE "new_StepResult" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "stepId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "selector" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "healedSelector" TEXT,
    "errorMessage" TEXT,
    "screenshot" TEXT,
    "screenshotPath" TEXT,
    "diffPixels" INTEGER,
    "diffPercent" REAL,
    "diffPath" TEXT,
    "visualStatus" TEXT NOT NULL DEFAULT 'not_required',
    "visualReviewedAt" DATETIME,
    "visualReviewedById" TEXT,
    "duration" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StepResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_StepResult" ("action", "createdAt", "diffPath", "diffPercent", "diffPixels", "duration", "errorMessage", "healedSelector", "id", "runId", "screenshot", "screenshotPath", "selector", "status", "stepId", "stepIndex") SELECT "action", "createdAt", "diffPath", "diffPercent", "diffPixels", "duration", "errorMessage", "healedSelector", "id", "runId", "screenshot", "screenshotPath", "selector", "status", "stepId", "stepIndex" FROM "StepResult";
DROP TABLE "StepResult";
ALTER TABLE "new_StepResult" RENAME TO "StepResult";
CREATE TABLE "new_Suite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "executionConfig" TEXT NOT NULL DEFAULT '{}',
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
    "executionConfig" TEXT NOT NULL DEFAULT '{}',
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
INSERT INTO "new_SuiteSchedule" ("active", "browser", "createdAt", "environment", "environmentId", "id", "intervalMinutes", "lastRunAt", "name", "nextRunAt", "privateLocationId", "suiteId", "targetUrl", "updatedAt", "userId", "webhookUrl", "workspaceId") SELECT "active", "browser", "createdAt", "environment", "environmentId", "id", "intervalMinutes", "lastRunAt", "name", "nextRunAt", "privateLocationId", "suiteId", "targetUrl", "updatedAt", "userId", "webhookUrl", "workspaceId" FROM "SuiteSchedule";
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
    "severity" TEXT DEFAULT 'Normal',
    "type" TEXT DEFAULT 'Other',
    "layer" TEXT DEFAULT 'Not set',
    "isFlaky" BOOLEAN NOT NULL DEFAULT false,
    "behavior" TEXT DEFAULT 'Not set',
    "automationStatus" TEXT DEFAULT 'Not automated',
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "preConditions" TEXT,
    "postConditions" TEXT,
    "externalId" TEXT,
    "flowId" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestCase_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "TestCase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestCase_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_TestCase" ("createdAt", "description", "externalId", "flowId", "id", "priority", "status", "tags", "title", "updatedAt", "userId", "workspaceId") SELECT "createdAt", "description", "externalId", "flowId", "id", "priority", "status", "tags", "title", "updatedAt", "userId", "workspaceId" FROM "TestCase";
DROP TABLE "TestCase";
ALTER TABLE "new_TestCase" RENAME TO "TestCase";
CREATE INDEX "TestCase_workspaceId_idx" ON "TestCase"("workspaceId");
CREATE UNIQUE INDEX "TestCase_workspaceId_externalId_key" ON "TestCase"("workspaceId", "externalId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "QualityPolicy_workspaceId_key" ON "QualityPolicy"("workspaceId");

-- CreateIndex
CREATE INDEX "AuditEvent_workspaceId_createdAt_idx" ON "AuditEvent"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_workspaceId_action_idx" ON "AuditEvent"("workspaceId", "action");

-- CreateIndex
CREATE INDEX "VisualBaseline_workspaceId_updatedAt_idx" ON "VisualBaseline"("workspaceId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "VisualBaseline_flowId_stepId_environment_browser_key" ON "VisualBaseline"("flowId", "stepId", "environment", "browser");

-- CreateIndex
CREATE INDEX "FailureCluster_workspaceId_lastSeenAt_idx" ON "FailureCluster"("workspaceId", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "FailureCluster_workspaceId_signature_key" ON "FailureCluster"("workspaceId", "signature");

-- CreateIndex
CREATE INDEX "FlowFragment_workspaceId_updatedAt_idx" ON "FlowFragment"("workspaceId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FlowFragment_workspaceId_name_key" ON "FlowFragment"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "TestDataSet_workspaceId_updatedAt_idx" ON "TestDataSet"("workspaceId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TestDataSet_workspaceId_name_key" ON "TestDataSet"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "NotificationPolicy_workspaceId_enabled_idx" ON "NotificationPolicy"("workspaceId", "enabled");

-- CreateIndex
CREATE INDEX "SsoConnection_workspaceId_enabled_idx" ON "SsoConnection"("workspaceId", "enabled");

-- CreateIndex
CREATE INDEX "Artifact_workspaceId_category_createdAt_idx" ON "Artifact"("workspaceId", "category", "createdAt");

-- CreateIndex
CREATE INDEX "Artifact_runId_idx" ON "Artifact"("runId");

-- CreateIndex
CREATE INDEX "Artifact_expiresAt_idx" ON "Artifact"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Artifact_provider_key_key" ON "Artifact"("provider", "key");
