ALTER TABLE "QualityPolicy" ADD COLUMN "securityMode" TEXT NOT NULL DEFAULT 'off';
ALTER TABLE "QualityPolicy" ADD COLUMN "securityChecks" TEXT NOT NULL DEFAULT '["https","nosniff","csp"]';
ALTER TABLE "QualityPolicy" ADD COLUMN "vulnerabilityThreshold" TEXT NOT NULL DEFAULT 'high';
