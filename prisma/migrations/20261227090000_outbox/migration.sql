-- CreateEnum
CREATE TYPE "MessageChannel" AS ENUM ('EMAIL', 'SMS', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('QUEUED', 'HELD', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED', 'UNKNOWN', 'CANCELLED');

-- AlterEnum
ALTER TYPE "ConsentChannel" ADD VALUE 'WHATSAPP';

-- AlterTable
ALTER TABLE "BlockedAddress" ADD COLUMN     "reason" TEXT NOT NULL DEFAULT 'asked';

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "quietFrom" INTEGER,
ADD COLUMN     "quietTo" INTEGER;

-- CreateTable
CREATE TABLE "OutboxMessage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'QUEUED',
    "purpose" TEXT NOT NULL,
    "toAddress" TEXT NOT NULL,
    "recordType" TEXT,
    "recordId" TEXT,
    "personal" BOOLEAN NOT NULL DEFAULT true,
    "quiet" BOOLEAN NOT NULL DEFAULT false,
    "subject" TEXT,
    "payload" TEXT,
    "ticketId" TEXT,
    "supportMessageId" TEXT,
    "runId" TEXT,
    "mailboxId" TEXT,
    "templateId" TEXT,
    "key" TEXT,
    "sendAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "service" TEXT,
    "providerId" TEXT,
    "errorCode" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "createdById" TEXT,
    "byName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutboxMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailService" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "fromName" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "secret" TEXT,
    "secretHint" TEXT,
    "host" TEXT,
    "port" INTEGER,
    "security" TEXT,
    "userName" TEXT,
    "hookSecret" TEXT,
    "hookToken" TEXT NOT NULL,
    "lastNoticeAt" TIMESTAMP(3),
    "pausedCode" TEXT,
    "pausedReason" TEXT,
    "pausedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activeAt" TIMESTAMP(3),

    CONSTRAINT "MailService_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerId" TEXT,
    "channel" "MessageChannel" NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT,
    "blocks" JSONB NOT NULL,
    "outsideId" TEXT,
    "outsideName" TEXT,
    "language" TEXT,
    "state" TEXT,
    "stateReason" TEXT,
    "updatedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutboxMessage_status_sendAfter_idx" ON "OutboxMessage"("status", "sendAfter");

-- CreateIndex
CREATE INDEX "OutboxMessage_workspaceId_status_createdAt_idx" ON "OutboxMessage"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxMessage_workspaceId_recordType_recordId_createdAt_idx" ON "OutboxMessage"("workspaceId", "recordType", "recordId", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxMessage_workspaceId_toAddress_createdAt_idx" ON "OutboxMessage"("workspaceId", "toAddress", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxMessage_workspaceId_providerId_idx" ON "OutboxMessage"("workspaceId", "providerId");

-- CreateIndex
CREATE INDEX "OutboxMessage_supportMessageId_idx" ON "OutboxMessage"("supportMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxMessage_workspaceId_key_key" ON "OutboxMessage"("workspaceId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "MailService_hookToken_key" ON "MailService"("hookToken");

-- CreateIndex
CREATE UNIQUE INDEX "MailService_workspaceId_active_key" ON "MailService"("workspaceId", "active");

-- CreateIndex
CREATE INDEX "MessageTemplate_workspaceId_channel_ownerId_idx" ON "MessageTemplate"("workspaceId", "channel", "ownerId");

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailService" ADD CONSTRAINT "MailService_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageTemplate" ADD CONSTRAINT "MessageTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
