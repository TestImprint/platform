-- AlterTable
ALTER TABLE "StepResult" ADD COLUMN "apiResult" TEXT;

-- AlterTable
ALTER TABLE "TestCaseResult" ADD COLUMN "definitionRevisionId" TEXT;
ALTER TABLE "TestCaseResult" ADD COLUMN "definitionSnapshot" TEXT;

-- CreateTable
CREATE TABLE "DefinitionRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "definition" TEXT NOT NULL,
    "actorId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DefinitionRevision_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeviceProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DeviceProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Release" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "targetDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Release_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TestPlan" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "releaseId" TEXT,
    "suiteId" TEXT,
    "executionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestPlan_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestPlan_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TestPlanCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "testPlanId" TEXT NOT NULL,
    "testCaseId" TEXT,
    "definitionSnapshot" TEXT NOT NULL,
    "definitionHash" TEXT NOT NULL,
    "testCaseRevisionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'untested',
    "assigneeId" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "evidence" TEXT NOT NULL DEFAULT '[]',
    "stepResults" TEXT NOT NULL DEFAULT '[]',
    "runId" TEXT,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestPlanCase_testPlanId_fkey" FOREIGN KEY ("testPlanId") REFERENCES "TestPlan" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestPlanCase_testCaseId_fkey" FOREIGN KEY ("testCaseId") REFERENCES "TestCase" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "TestPlanCase_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TestPlanCaseResult" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "testPlanCaseId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "evidence" TEXT NOT NULL DEFAULT '[]',
    "stepResults" TEXT NOT NULL DEFAULT '[]',
    "runId" TEXT,
    "definitionHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TestPlanCaseResult_testPlanCaseId_fkey" FOREIGN KEY ("testPlanCaseId") REFERENCES "TestPlanCase" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestPlanCaseResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Requirement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "releaseId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Requirement_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Requirement_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RequirementCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requirementId" TEXT NOT NULL,
    "testCaseId" TEXT,
    "definitionSnapshot" TEXT NOT NULL,
    "definitionHash" TEXT NOT NULL,
    "testCaseRevisionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RequirementCase_requirementId_fkey" FOREIGN KEY ("requirementId") REFERENCES "Requirement" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RequirementCase_testCaseId_fkey" FOREIGN KEY ("testCaseId") REFERENCES "TestCase" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DefectConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" TEXT NOT NULL DEFAULT '{}',
    "encryptedToken" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DefectConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DefectLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clusterId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "issueId" TEXT,
    "issueKey" TEXT,
    "issueUrl" TEXT,
    "remoteStatus" TEXT,
    "remoteState" TEXT,
    "syncState" TEXT NOT NULL DEFAULT 'creating',
    "lastError" TEXT,
    "operationToken" TEXT,
    "operationExpiresAt" DATETIME,
    "lastSyncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DefectLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DefectLink_clusterId_fkey" FOREIGN KEY ("clusterId") REFERENCES "FailureCluster" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DefectLink_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "DefectConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "maxAttempts" INTEGER NOT NULL DEFAULT 1,
    "retryOfId" TEXT,
    "matrixKey" TEXT,
    "executionDefinition" TEXT,
    "environmentSnapshot" TEXT,
    "definitionRevisionId" TEXT,
    "deviceProfileId" TEXT,
    "deviceProfileKey" TEXT NOT NULL DEFAULT 'desktop',
    "deviceConfig" TEXT NOT NULL DEFAULT '{}',
    "testPlanId" TEXT,
    "parameters" TEXT NOT NULL DEFAULT '{}',
    "metrics" TEXT NOT NULL DEFAULT '{}',
    "accessibility" TEXT NOT NULL DEFAULT '{}',
    "quarantined" BOOLEAN NOT NULL DEFAULT false,
    "failureSignature" TEXT,
    "visualReviewStatus" TEXT NOT NULL DEFAULT 'not_required',
    "qualityFinalizedAt" DATETIME,
    "workerClaimToken" TEXT,
    "workerClaimedAt" DATETIME,
    "workerHeartbeatAt" DATETIME,
    "workerLeaseExpiresAt" DATETIME,
    "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,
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
    CONSTRAINT "Run_deviceProfileId_fkey" FOREIGN KEY ("deviceProfileId") REFERENCES "DeviceProfile" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_testPlanId_fkey" FOREIGN KEY ("testPlanId") REFERENCES "TestPlan" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "Suite" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_suiteScheduleId_fkey" FOREIGN KEY ("suiteScheduleId") REFERENCES "SuiteSchedule" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_failureClusterId_fkey" FOREIGN KEY ("failureClusterId") REFERENCES "FailureCluster" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Run" ("accessibility", "alertWebhookUrl", "attempt", "browser", "commitSha", "createdAt", "dispatchAttempts", "duration", "environment", "environmentId", "executionMode", "failureClusterId", "failureSignature", "finishedAt", "flowId", "id", "matrixKey", "maxAttempts", "metrics", "parameters", "privateLocationId", "qualityFinalizedAt", "quarantined", "repoSlug", "retryOfId", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "visualReviewStatus", "workerClaimToken", "workerClaimedAt", "workerHeartbeatAt", "workerLeaseExpiresAt", "workspaceId") SELECT "accessibility", "alertWebhookUrl", "attempt", "browser", "commitSha", "createdAt", "dispatchAttempts", "duration", "environment", "environmentId", "executionMode", "failureClusterId", "failureSignature", "finishedAt", "flowId", "id", "matrixKey", "maxAttempts", "metrics", "parameters", "privateLocationId", "qualityFinalizedAt", "quarantined", "repoSlug", "retryOfId", "status", "suiteId", "suiteScheduleId", "targetUrl", "triggerSource", "userId", "visualReviewStatus", "workerClaimToken", "workerClaimedAt", "workerHeartbeatAt", "workerLeaseExpiresAt", "workspaceId" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
CREATE INDEX "Run_executionMode_privateLocationId_status_createdAt_idx" ON "Run"("executionMode", "privateLocationId", "status", "createdAt");
CREATE INDEX "Run_workspaceId_createdAt_idx" ON "Run"("workspaceId", "createdAt");
CREATE INDEX "Run_workspaceId_failureSignature_idx" ON "Run"("workspaceId", "failureSignature");
CREATE INDEX "Run_retryOfId_idx" ON "Run"("retryOfId");
CREATE INDEX "Run_executionMode_status_workerLeaseExpiresAt_idx" ON "Run"("executionMode", "status", "workerLeaseExpiresAt");
CREATE INDEX "Run_workerClaimToken_idx" ON "Run"("workerClaimToken");
CREATE TABLE "new_VisualBaseline" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "environment" TEXT NOT NULL DEFAULT '*',
    "browser" TEXT NOT NULL DEFAULT 'chromium',
    "deviceProfileKey" TEXT NOT NULL DEFAULT 'desktop',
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
INSERT INTO "new_VisualBaseline" ("approvedAt", "approvedById", "artifactPath", "browser", "createdAt", "environment", "flowId", "id", "ignoreRegions", "status", "stepId", "stepIndex", "updatedAt", "workspaceId") SELECT "approvedAt", "approvedById", "artifactPath", "browser", "createdAt", "environment", "flowId", "id", "ignoreRegions", "status", "stepId", "stepIndex", "updatedAt", "workspaceId" FROM "VisualBaseline";
DROP TABLE "VisualBaseline";
ALTER TABLE "new_VisualBaseline" RENAME TO "VisualBaseline";
CREATE INDEX "VisualBaseline_workspaceId_updatedAt_idx" ON "VisualBaseline"("workspaceId", "updatedAt");
CREATE UNIQUE INDEX "VisualBaseline_flowId_stepId_environment_browser_deviceProfileKey_key" ON "VisualBaseline"("flowId", "stepId", "environment", "browser", "deviceProfileKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "DefinitionRevision_workspaceId_entityType_entityId_createdAt_idx" ON "DefinitionRevision"("workspaceId", "entityType", "entityId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DefinitionRevision_workspaceId_entityType_entityId_version_key" ON "DefinitionRevision"("workspaceId", "entityType", "entityId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceProfile_workspaceId_name_key" ON "DeviceProfile"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "Release_workspaceId_updatedAt_idx" ON "Release"("workspaceId", "updatedAt");

-- CreateIndex
CREATE INDEX "TestPlan_workspaceId_releaseId_idx" ON "TestPlan"("workspaceId", "releaseId");

-- CreateIndex
CREATE UNIQUE INDEX "TestPlanCase_testPlanId_testCaseId_key" ON "TestPlanCase"("testPlanId", "testCaseId");

-- CreateIndex
CREATE INDEX "TestPlanCaseResult_testPlanCaseId_createdAt_idx" ON "TestPlanCaseResult"("testPlanCaseId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Requirement_workspaceId_key_key" ON "Requirement"("workspaceId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "RequirementCase_requirementId_testCaseId_key" ON "RequirementCase"("requirementId", "testCaseId");

-- CreateIndex
CREATE INDEX "DefectConnection_workspaceId_provider_idx" ON "DefectConnection"("workspaceId", "provider");

-- CreateIndex
CREATE INDEX "DefectLink_workspaceId_updatedAt_idx" ON "DefectLink"("workspaceId", "updatedAt");

-- CreateIndex
CREATE INDEX "DefectLink_connectionId_idx" ON "DefectLink"("connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "DefectLink_clusterId_connectionId_key" ON "DefectLink"("clusterId", "connectionId");
