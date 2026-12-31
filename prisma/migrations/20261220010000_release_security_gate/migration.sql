-- Releases opt into security evidence by pinning a commit. Missing reports must
-- keep approval blocked even if a referenced report is no longer available.
ALTER TABLE "Release" ADD COLUMN "securityCommitSha" TEXT;
ALTER TABLE "Release" ADD COLUMN "securityReportId" TEXT;
