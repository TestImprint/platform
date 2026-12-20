-- AlterTable
ALTER TABLE "FlowGeneration" ADD COLUMN "snapshotBlobPath" TEXT;
ALTER TABLE "FlowGeneration" ADD COLUMN "snapshotByteSize" INTEGER;
ALTER TABLE "FlowGeneration" ADD COLUMN "snapshotCheckpoints" TEXT;
ALTER TABLE "FlowGeneration" ADD COLUMN "snapshotDurationMs" INTEGER;
