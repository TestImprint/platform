-- Add nullable relationships in place, preserving existing runs and flow links.
ALTER TABLE "Suite" ADD COLUMN "parentId" TEXT REFERENCES "Suite"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TestCase" ADD COLUMN "suiteId" TEXT REFERENCES "Suite"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Suite_parentId_idx" ON "Suite"("parentId");
CREATE INDEX "TestCase_suiteId_idx" ON "TestCase"("suiteId");

-- CreateTable
CREATE TABLE "LibraryBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "remoteId" TEXT,
    "localHash" TEXT NOT NULL,
    "remoteHash" TEXT NOT NULL,
    "previousRemoteHash" TEXT,
    "state" TEXT NOT NULL DEFAULT 'linked',
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LibraryBinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "LibraryBinding_workspaceId_source_project_kind_localId_key" ON "LibraryBinding"("workspaceId", "source", "project", "kind", "localId");

-- CreateIndex
CREATE UNIQUE INDEX "LibraryBinding_workspaceId_source_project_kind_remoteId_key" ON "LibraryBinding"("workspaceId", "source", "project", "kind", "remoteId");
