-- AlterTable
ALTER TABLE "TestCase" ADD COLUMN "externalId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "TestCase_workspaceId_externalId_key" ON "TestCase"("workspaceId", "externalId");
