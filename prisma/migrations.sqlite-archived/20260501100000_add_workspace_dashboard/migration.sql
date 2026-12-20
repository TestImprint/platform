-- CreateTable
CREATE TABLE "WorkspaceDashboard" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "passwordHash" TEXT,
    "includedSuiteIds" TEXT NOT NULL DEFAULT '[]',
    "showFailureDetails" BOOLEAN NOT NULL DEFAULT true,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "WorkspaceDashboard_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceDashboard_workspaceId_key" ON "WorkspaceDashboard"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceDashboard_slug_key" ON "WorkspaceDashboard"("slug");
