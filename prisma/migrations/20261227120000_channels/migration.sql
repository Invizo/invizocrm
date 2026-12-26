-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SupportTicketChannel" ADD VALUE 'WHATSAPP';
ALTER TYPE "SupportTicketChannel" ADD VALUE 'SMS';

-- AlterTable
ALTER TABLE "SupportMessage" ADD COLUMN     "outsideId" TEXT;

-- AlterTable
ALTER TABLE "SupportTicket" ADD COLUMN     "channelNumberId" TEXT;

-- CreateTable
CREATE TABLE "ChannelAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'telnyx',
    "apiKey" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "hookToken" TEXT NOT NULL,
    "profileId" TEXT,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "balance" DECIMAL(14,4),
    "currency" TEXT,
    "problem" TEXT,
    "problemText" TEXT,
    "checkedAt" TIMESTAMP(3),
    "lastNoticeAt" TIMESTAMP(3),
    "fetchedUntil" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "gapFrom" TIMESTAMP(3),
    "gapTo" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelNumber" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "number" TEXT NOT NULL,
    "name" TEXT,
    "outsideId" TEXT,
    "accountId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "stateText" TEXT,
    "quality" TEXT,
    "botEnabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelNumber_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelNotice" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "payload" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "ChannelNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChannelAccount_workspaceId_key" ON "ChannelAccount"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelAccount_hookToken_key" ON "ChannelAccount"("hookToken");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelNumber_workspaceId_channel_number_key" ON "ChannelNumber"("workspaceId", "channel", "number");

-- CreateIndex
CREATE INDEX "ChannelNotice_doneAt_receivedAt_idx" ON "ChannelNotice"("doneAt", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelNotice_workspaceId_eventId_key" ON "ChannelNotice"("workspaceId", "eventId");

-- CreateIndex
CREATE INDEX "OutboxMessage_workspaceId_supportMessageId_idx" ON "OutboxMessage"("workspaceId", "supportMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportMessage_workspaceId_outsideId_key" ON "SupportMessage"("workspaceId", "outsideId");

-- AddForeignKey
ALTER TABLE "ChannelAccount" ADD CONSTRAINT "ChannelAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelNumber" ADD CONSTRAINT "ChannelNumber_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelNumber" ADD CONSTRAINT "ChannelNumber_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelNotice" ADD CONSTRAINT "ChannelNotice_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_channelNumberId_fkey" FOREIGN KEY ("channelNumberId") REFERENCES "ChannelNumber"("id") ON DELETE SET NULL ON UPDATE CASCADE;

SELECT separate_workspaces();
