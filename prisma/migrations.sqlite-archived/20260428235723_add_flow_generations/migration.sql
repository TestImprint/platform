-- CreateTable
CREATE TABLE "FlowGeneration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "targetUrl" TEXT NOT NULL,
    "environmentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "model" TEXT NOT NULL DEFAULT 'claude-sonnet-4-6',
    "steps" TEXT NOT NULL DEFAULT '[]',
    "trace" TEXT NOT NULL DEFAULT '[]',
    "finalScreenshot" TEXT,
    "costUsd" REAL NOT NULL DEFAULT 0,
    "tokensIn" INTEGER NOT NULL DEFAULT 0,
    "tokensOut" INTEGER NOT NULL DEFAULT 0,
    "savedFlowId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "FlowGeneration_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "FlowGeneration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "FlowGeneration_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "FlowGeneration_savedFlowId_fkey" FOREIGN KEY ("savedFlowId") REFERENCES "Flow" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "FlowGeneration_workspaceId_createdAt_idx" ON "FlowGeneration"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "FlowGeneration_userId_idx" ON "FlowGeneration"("userId");
