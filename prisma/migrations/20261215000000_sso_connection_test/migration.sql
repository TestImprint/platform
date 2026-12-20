-- Existing providers retain their configuration and sign-in status.
ALTER TABLE "SsoConnection" ADD COLUMN "lastTestedAt" DATETIME;
