-- CreateTable
CREATE TABLE "MobileProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "privateLocationId" TEXT,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "config" TEXT NOT NULL DEFAULT '{}',
    "encryptedCredentials" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MobileProvider_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MobileProvider_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MobileDevice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "privateLocationId" TEXT,
    "providerId" TEXT,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "driver" TEXT NOT NULL DEFAULT 'appium',
    "udid" TEXT,
    "platformVersion" TEXT,
    "browserName" TEXT NOT NULL DEFAULT 'Chrome',
    "capabilities" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'offline',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" DATETIME,
    "leaseToken" TEXT,
    "leaseRunId" TEXT,
    "leaseExpiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MobileDevice_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MobileDevice_privateLocationId_fkey" FOREIGN KEY ("privateLocationId") REFERENCES "PrivateLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "MobileDevice_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "MobileProvider" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MobileAppBuild" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "fileName" TEXT,
    "storagePath" TEXT,
    "byteSize" INTEGER,
    "checksum" TEXT,
    "remoteRef" TEXT,
    "appPackage" TEXT,
    "bundleId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MobileAppBuild_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeviceSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "runId" TEXT,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'run',
    "status" TEXT NOT NULL DEFAULT 'active',
    "expiresAt" DATETIME NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "metadata" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "DeviceSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceSession_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "MobileDevice" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceSession_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE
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
    "mobileTarget" TEXT,
    "mobileResult" TEXT,
    "mobileDeviceId" TEXT,
    "appBuildId" TEXT,
    "deviceSessionToken" TEXT,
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
    CONSTRAINT "Run_mobileDeviceId_fkey" FOREIGN KEY ("mobileDeviceId") REFERENCES "MobileDevice" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_appBuildId_fkey" FOREIGN KEY ("appBuildId") REFERENCES "MobileAppBuild" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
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
INSERT INTO "new_Run" ("accessibility", "alertWebhookUrl", "attempt", "browser", "commitSha", "createdAt", "definitionRevisionId", "deviceConfig", "deviceProfileId", "deviceProfileKey", "dispatchAttempts", "duration", "environment", "environmentId", "environmentSnapshot", "executionDefinition", "executionMode", "failureClusterId", "failureSignature", "finishedAt", "flowId", "id", "matrixKey", "maxAttempts", "metrics", "parameters", "privateLocationId", "qualityFinalizedAt", "quarantined", "repoSlug", "retryOfId", "status", "suiteId", "suiteScheduleId", "targetUrl", "testPlanId", "triggerSource", "userId", "visualReviewStatus", "workerClaimToken", "workerClaimedAt", "workerHeartbeatAt", "workerLeaseExpiresAt", "workspaceId") SELECT "accessibility", "alertWebhookUrl", "attempt", "browser", "commitSha", "createdAt", "definitionRevisionId", "deviceConfig", "deviceProfileId", "deviceProfileKey", "dispatchAttempts", "duration", "environment", "environmentId", "environmentSnapshot", "executionDefinition", "executionMode", "failureClusterId", "failureSignature", "finishedAt", "flowId", "id", "matrixKey", "maxAttempts", "metrics", "parameters", "privateLocationId", "qualityFinalizedAt", "quarantined", "repoSlug", "retryOfId", "status", "suiteId", "suiteScheduleId", "targetUrl", "testPlanId", "triggerSource", "userId", "visualReviewStatus", "workerClaimToken", "workerClaimedAt", "workerHeartbeatAt", "workerLeaseExpiresAt", "workspaceId" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
CREATE INDEX "Run_executionMode_privateLocationId_status_createdAt_idx" ON "Run"("executionMode", "privateLocationId", "status", "createdAt");
CREATE INDEX "Run_workspaceId_createdAt_idx" ON "Run"("workspaceId", "createdAt");
CREATE INDEX "Run_workspaceId_failureSignature_idx" ON "Run"("workspaceId", "failureSignature");
CREATE INDEX "Run_retryOfId_idx" ON "Run"("retryOfId");
CREATE INDEX "Run_executionMode_status_workerLeaseExpiresAt_idx" ON "Run"("executionMode", "status", "workerLeaseExpiresAt");
CREATE INDEX "Run_workerClaimToken_idx" ON "Run"("workerClaimToken");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "MobileProvider_workspaceId_provider_idx" ON "MobileProvider"("workspaceId", "provider");

-- CreateIndex
CREATE INDEX "MobileDevice_workspaceId_status_idx" ON "MobileDevice"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "MobileDevice_leaseExpiresAt_idx" ON "MobileDevice"("leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "MobileDevice_privateLocationId_udid_key" ON "MobileDevice"("privateLocationId", "udid");

-- CreateIndex
CREATE INDEX "MobileAppBuild_workspaceId_createdAt_idx" ON "MobileAppBuild"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceSession_token_key" ON "DeviceSession"("token");

-- CreateIndex
CREATE INDEX "DeviceSession_workspaceId_status_idx" ON "DeviceSession"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "DeviceSession_deviceId_expiresAt_idx" ON "DeviceSession"("deviceId", "expiresAt");

-- CreateIndex
CREATE INDEX "DeviceSession_runId_idx" ON "DeviceSession"("runId");
