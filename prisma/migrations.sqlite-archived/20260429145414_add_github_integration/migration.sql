-- AlterTable
ALTER TABLE "Integration" ADD COLUMN "defaultRepo" TEXT;

-- AlterTable
ALTER TABLE "Run" ADD COLUMN "commitSha" TEXT;
ALTER TABLE "Run" ADD COLUMN "repoSlug" TEXT;
