CREATE TABLE "WorkspaceAddon" (
    "workspaceId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "manifest" TEXT NOT NULL,
    "previousManifest" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    PRIMARY KEY ("workspaceId", "id"),
    CONSTRAINT "WorkspaceAddon_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "WorkspaceAddon_one_enabled_per_workspace"
    ON "WorkspaceAddon"("workspaceId") WHERE "enabled" = 1;
