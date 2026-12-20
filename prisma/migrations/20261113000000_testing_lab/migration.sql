ALTER TABLE "StepResult" ADD COLUMN "advancedResult" TEXT;
CREATE TABLE "LabRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "data" TEXT NOT NULL DEFAULT '{}',
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdById" TEXT,
  "parentId" TEXT,
  "expiresAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "LabRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "LabEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "recordId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "data" TEXT NOT NULL DEFAULT '{}',
  "authorId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LabEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "LabEvent_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "LabRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "LabRecord_workspaceId_kind_createdAt_idx" ON "LabRecord"("workspaceId", "kind", "createdAt");
CREATE INDEX "LabRecord_workspaceId_parentId_idx" ON "LabRecord"("workspaceId", "parentId");
CREATE INDEX "LabRecord_kind_status_expiresAt_idx" ON "LabRecord"("kind", "status", "expiresAt");
CREATE INDEX "LabEvent_workspaceId_recordId_createdAt_idx" ON "LabEvent"("workspaceId", "recordId", "createdAt");
