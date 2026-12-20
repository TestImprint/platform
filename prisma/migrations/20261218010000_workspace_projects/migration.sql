CREATE TABLE "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Project_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Project_workspaceId_nameKey_key" ON "Project"("workspaceId", "nameKey");

ALTER TABLE "Flow" ADD COLUMN "projectId" TEXT REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Flow_workspaceId_projectId_idx" ON "Flow"("workspaceId", "projectId");

ALTER TABLE "Suite" ADD COLUMN "projectId" TEXT REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Suite_workspaceId_projectId_idx" ON "Suite"("workspaceId", "projectId");

ALTER TABLE "TestCase" ADD COLUMN "projectId" TEXT REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "TestCase_workspaceId_projectId_idx" ON "TestCase"("workspaceId", "projectId");

ALTER TABLE "Release" ADD COLUMN "projectId" TEXT REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Release_workspaceId_projectId_idx" ON "Release"("workspaceId", "projectId");

ALTER TABLE "Requirement" ADD COLUMN "projectId" TEXT REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Requirement_workspaceId_projectId_idx" ON "Requirement"("workspaceId", "projectId");
