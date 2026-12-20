CREATE TABLE "WorkspaceOwnershipTransfer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    CONSTRAINT "WorkspaceOwnershipTransfer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkspaceOwnershipTransfer_workspaceId_recipientId_fkey" FOREIGN KEY ("workspaceId", "recipientId") REFERENCES "WorkspaceMember" ("workspaceId", "userId") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "WorkspaceOwnershipTransfer_workspaceId_key" ON "WorkspaceOwnershipTransfer"("workspaceId");
