-- AlterTable
ALTER TABLE "StepResult" ADD COLUMN "diffPath" TEXT;
ALTER TABLE "StepResult" ADD COLUMN "diffPercent" REAL;
ALTER TABLE "StepResult" ADD COLUMN "diffPixels" INTEGER;
ALTER TABLE "StepResult" ADD COLUMN "screenshotPath" TEXT;
