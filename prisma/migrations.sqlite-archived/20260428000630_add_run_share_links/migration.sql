-- CreateTable
CREATE TABLE "RunShareLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" DATETIME,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RunShareLink_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "RunShareLink_token_key" ON "RunShareLink"("token");

-- CreateIndex
CREATE INDEX "RunShareLink_token_idx" ON "RunShareLink"("token");

-- CreateIndex
CREATE INDEX "RunShareLink_runId_idx" ON "RunShareLink"("runId");
