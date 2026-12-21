CREATE TABLE "TestPlanTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TestPlanTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TestPlanTemplate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "TestPlanTemplate_workspaceId_projectId_idx" ON "TestPlanTemplate"("workspaceId", "projectId");

CREATE TABLE "TestPlanTemplateCase" (
    "templateId" TEXT NOT NULL,
    "testCaseId" TEXT NOT NULL,
    "assigneeId" TEXT,
    "position" INTEGER NOT NULL,
    PRIMARY KEY ("templateId", "testCaseId"),
    CONSTRAINT "TestPlanTemplateCase_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "TestPlanTemplate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "TestPlan" ADD COLUMN "templateId" TEXT REFERENCES "TestPlanTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "TestPlan_templateId_createdAt_idx" ON "TestPlan"("templateId", "createdAt");
