-- AlterTable
ALTER TABLE "SupportWorkspaceSettings" ADD COLUMN     "reviewPickedAt" TIMESTAMP(3),
ADD COLUMN     "reviewRandom" INTEGER NOT NULL DEFAULT 5;

-- CreateTable
CREATE TABLE "BotReview" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "ticketId" TEXT NOT NULL,
    "signs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "serious" TEXT,
    "verdict" TEXT,
    "turnId" TEXT,
    "note" TEXT,
    "reviewedById" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotCheck" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "reviewId" TEXT,
    "ticketId" TEXT,
    "question" TEXT NOT NULL,
    "before" TEXT,
    "answer" TEXT,
    "outcome" TEXT,
    "reason" TEXT,
    "askedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BotReview_workspaceId_verdict_createdAt_idx" ON "BotReview"("workspaceId", "verdict", "createdAt");

-- CreateIndex
CREATE INDEX "BotReview_ticketId_idx" ON "BotReview"("ticketId");

-- CreateIndex
CREATE INDEX "BotCheck_workspaceId_websiteId_settledAt_idx" ON "BotCheck"("workspaceId", "websiteId", "settledAt");

-- CreateIndex
CREATE INDEX "BotCheck_reviewId_idx" ON "BotCheck"("reviewId");

-- CreateIndex
CREATE INDEX "BotCheck_ticketId_idx" ON "BotCheck"("ticketId");

-- AddForeignKey
ALTER TABLE "BotReview" ADD CONSTRAINT "BotReview_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotReview" ADD CONSTRAINT "BotReview_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotCheck" ADD CONSTRAINT "BotCheck_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotCheck" ADD CONSTRAINT "BotCheck_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "BotReview"("id") ON DELETE SET NULL ON UPDATE CASCADE;

SELECT separate_workspaces();
