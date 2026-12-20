ALTER TABLE "Flow" ADD COLUMN "externalTestKey" TEXT;
ALTER TABLE "Run" ADD COLUMN "importedReportId" TEXT REFERENCES "ImportedReport"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Run" ADD COLUMN "externalTestId" TEXT;
ALTER TABLE "Run" ADD COLUMN "importMetadata" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "Run" ADD COLUMN "suiteBatchId" TEXT;
CREATE TABLE "ImportedReport" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "framework" TEXT NOT NULL,
  "format" TEXT NOT NULL,
  "reportId" TEXT NOT NULL,
  "contentHash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'processing',
  "suiteId" TEXT,
  "metadata" TEXT NOT NULL DEFAULT '{}',
  "summary" TEXT NOT NULL DEFAULT '{}',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" DATETIME,
  CONSTRAINT "ImportedReport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Flow_workspaceId_source_externalTestKey_key" ON "Flow"("workspaceId", "source", "externalTestKey");
CREATE UNIQUE INDEX "Run_importedReportId_externalTestId_key" ON "Run"("importedReportId", "externalTestId");
CREATE UNIQUE INDEX "ImportedReport_workspaceId_framework_reportId_key" ON "ImportedReport"("workspaceId", "framework", "reportId");
CREATE INDEX "ImportedReport_workspaceId_createdAt_idx" ON "ImportedReport"("workspaceId", "createdAt");
CREATE INDEX "Run_workspaceId_suiteId_suiteBatchId_idx" ON "Run"("workspaceId", "suiteId", "suiteBatchId");
