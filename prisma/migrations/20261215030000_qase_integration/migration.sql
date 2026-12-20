-- AlterTable
ALTER TABLE "TestCase" ADD COLUMN "qaseCaseId" INTEGER;

-- CreateTable
CREATE TABLE "QaseConnection" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "QaseConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QasePublication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "resultId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "caseId" INTEGER NOT NULL,
    "runId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "hash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "QasePublication_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QasePublication_resultId_fkey" FOREIGN KEY ("resultId") REFERENCES "TestCaseResult" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "QasePublication_workspaceId_code_caseId_idx" ON "QasePublication"("workspaceId", "code", "caseId");

-- CreateIndex
CREATE UNIQUE INDEX "QasePublication_workspaceId_resultId_code_runId_key" ON "QasePublication"("workspaceId", "resultId", "code", "runId");

