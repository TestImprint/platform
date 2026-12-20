ALTER TABLE "Run" ADD COLUMN "browserCloudTarget" TEXT;
ALTER TABLE "Run" ADD COLUMN "browserCloudResult" TEXT;
CREATE TABLE "IntegrationOutbox" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "workspaceId" TEXT NOT NULL,
 "eventKey" TEXT NOT NULL,
 "destinationId" TEXT NOT NULL,
 "payload" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'pending',
 "attempts" INTEGER NOT NULL DEFAULT 0,
 "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "claimToken" TEXT,
 "leaseExpiresAt" DATETIME,
 "lastError" TEXT,
 "deliveredAt" DATETIME,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL,
 CONSTRAINT "IntegrationOutbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "IntegrationOutbox_eventKey_destinationId_key" ON "IntegrationOutbox"("eventKey", "destinationId");
CREATE INDEX "IntegrationOutbox_status_nextAttemptAt_idx" ON "IntegrationOutbox"("status", "nextAttemptAt");
CREATE INDEX "IntegrationOutbox_workspaceId_createdAt_idx" ON "IntegrationOutbox"("workspaceId", "createdAt");
