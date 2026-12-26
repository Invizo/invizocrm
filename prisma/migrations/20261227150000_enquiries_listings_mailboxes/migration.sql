-- CreateEnum
CREATE TYPE "EnquiryStatus" AS ENUM ('NEW', 'LEAD', 'DOUBLE', 'REVIEW', 'DISMISSED');

-- CreateEnum
CREATE TYPE "SourceStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED');

-- CreateEnum
CREATE TYPE "ItemStatus" AS ENUM ('APPLIED', 'HELD', 'GONE');

-- CreateTable
CREATE TABLE "IntakeBox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "hookToken" TEXT NOT NULL,
    "host" TEXT,
    "port" INTEGER,
    "security" TEXT,
    "userName" TEXT,
    "password" TEXT,
    "folder" TEXT NOT NULL DEFAULT 'INBOX',
    "uidValidity" TEXT,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "checkedAt" TIMESTAMP(3),
    "error" TEXT,
    "failingSince" TIMESTAMP(3),
    "answerOn" BOOLEAN NOT NULL DEFAULT false,
    "answerSubject" TEXT,
    "answerText" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntakeBox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortalConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hookToken" TEXT NOT NULL,
    "pullUrl" TEXT,
    "pullSecret" TEXT,
    "position" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "checkedAt" TIMESTAMP(3),
    "lastEnquiryAt" TIMESTAMP(3),
    "error" TEXT,
    "failingSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortalConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Enquiry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "connectionId" TEXT,
    "key" TEXT NOT NULL,
    "sender" TEXT,
    "subject" TEXT,
    "original" JSONB NOT NULL,
    "status" "EnquiryStatus" NOT NULL DEFAULT 'NEW',
    "reader" TEXT,
    "reason" TEXT,
    "values" JSONB NOT NULL DEFAULT '{}',
    "leadId" TEXT,
    "handledByName" TEXT,
    "handledAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Enquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "eventId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingSource" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "address" TEXT,
    "userName" TEXT,
    "secret" TEXT,
    "hostKey" TEXT,
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "rules" JSONB NOT NULL DEFAULT '{}',
    "everyHours" INTEGER NOT NULL DEFAULT 24,
    "assignedToId" TEXT,
    "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "publish" BOOLEAN NOT NULL DEFAULT false,
    "status" "SourceStatus" NOT NULL DEFAULT 'DRAFT',
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastGoodAt" TIMESTAMP(3),
    "error" TEXT,
    "failingSince" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "ListingSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "propertyId" TEXT,
    "raw" JSONB,
    "hash" TEXT NOT NULL,
    "status" "ItemStatus" NOT NULL,
    "problems" JSONB NOT NULL DEFAULT '[]',
    "values" JSONB NOT NULL DEFAULT '{}',
    "overrides" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "extra" JSONB NOT NULL DEFAULT '{}',
    "photosHash" TEXT,
    "seenRunId" TEXT,
    "seenAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListingItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ListingRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutsideAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "mail" BOOLEAN NOT NULL DEFAULT false,
    "calendar" BOOLEAN NOT NULL DEFAULT false,
    "brokenAt" TIMESTAMP(3),
    "brokenReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutsideAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mailbox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "ownerId" TEXT,
    "address" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "memberIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" TEXT NOT NULL DEFAULT 'record',
    "folders" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startOn" TIMESTAMP(3) NOT NULL,
    "makeLeads" BOOLEAN NOT NULL DEFAULT false,
    "positions" JSONB NOT NULL DEFAULT '{}',
    "privateAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "checkedAt" TIMESTAMP(3),
    "firstSyncAt" TIMESTAMP(3),
    "error" TEXT,
    "failingSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mailbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailMessage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "outsideId" TEXT NOT NULL,
    "messageId" TEXT,
    "threadKey" TEXT NOT NULL,
    "incoming" BOOLEAN NOT NULL,
    "fromName" TEXT,
    "fromAddress" TEXT NOT NULL,
    "toAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ccAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subject" TEXT NOT NULL DEFAULT '',
    "snippet" TEXT NOT NULL DEFAULT '',
    "text" TEXT,
    "html" TEXT,
    "files" JSONB NOT NULL DEFAULT '[]',
    "sentAt" TIMESTAMP(3) NOT NULL,
    "seen" BOOLEAN NOT NULL DEFAULT true,
    "isPrivate" BOOLEAN NOT NULL DEFAULT false,
    "people" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailThread" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "threadKey" TEXT NOT NULL,
    "assignedToId" TEXT,
    "doneAt" TIMESTAMP(3),
    "typingById" TEXT,
    "typingAt" TIMESTAMP(3),

    CONSTRAINT "MailThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailDraft" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "answersId" TEXT,
    "toAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ccAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subject" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "propertyIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fileIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "recordType" TEXT,
    "recordId" TEXT,
    "outboxId" TEXT,
    "sendAt" TIMESTAMP(3),
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutsideCalendar" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "outsideId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "blocks" BOOLEAN NOT NULL DEFAULT false,
    "target" BOOLEAN NOT NULL DEFAULT false,
    "writable" BOOLEAN NOT NULL DEFAULT false,
    "position" TEXT,
    "checkedAt" TIMESTAMP(3),
    "error" TEXT,
    "failingSince" TIMESTAMP(3),

    CONSTRAINT "OutsideCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusyTime" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "outsideId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusyTime_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventCopy" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "outsideId" TEXT,
    "version" TEXT,
    "written" TEXT,
    "movedAt" TIMESTAMP(3),
    "error" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventCopy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IntakeBox_workspaceId_key" ON "IntakeBox"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "IntakeBox_hookToken_key" ON "IntakeBox"("hookToken");

-- CreateIndex
CREATE UNIQUE INDEX "PortalConnection_hookToken_key" ON "PortalConnection"("hookToken");

-- CreateIndex
CREATE INDEX "PortalConnection_workspaceId_idx" ON "PortalConnection"("workspaceId");

-- CreateIndex
CREATE INDEX "Enquiry_workspaceId_status_receivedAt_idx" ON "Enquiry"("workspaceId", "status", "receivedAt");

-- CreateIndex
CREATE INDEX "Enquiry_workspaceId_leadId_idx" ON "Enquiry"("workspaceId", "leadId");

-- CreateIndex
CREATE UNIQUE INDEX "Enquiry_workspaceId_key_key" ON "Enquiry"("workspaceId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "BookingLink_tokenHash_key" ON "BookingLink"("tokenHash");

-- CreateIndex
CREATE INDEX "BookingLink_workspaceId_leadId_idx" ON "BookingLink"("workspaceId", "leadId");

-- CreateIndex
CREATE INDEX "ListingSource_workspaceId_idx" ON "ListingSource"("workspaceId");

-- CreateIndex
CREATE INDEX "ListingSource_status_nextRunAt_idx" ON "ListingSource"("status", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "ListingItem_propertyId_key" ON "ListingItem"("propertyId");

-- CreateIndex
CREATE INDEX "ListingItem_workspaceId_externalId_idx" ON "ListingItem"("workspaceId", "externalId");

-- CreateIndex
CREATE INDEX "ListingItem_workspaceId_sourceId_status_idx" ON "ListingItem"("workspaceId", "sourceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ListingItem_sourceId_externalId_key" ON "ListingItem"("sourceId", "externalId");

-- CreateIndex
CREATE INDEX "ListingRun_workspaceId_sourceId_startedAt_idx" ON "ListingRun"("workspaceId", "sourceId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "OutsideAccount_workspaceId_userId_provider_address_key" ON "OutsideAccount"("workspaceId", "userId", "provider", "address");

-- CreateIndex
CREATE UNIQUE INDEX "Mailbox_accountId_key" ON "Mailbox"("accountId");

-- CreateIndex
CREATE INDEX "Mailbox_workspaceId_ownerId_idx" ON "Mailbox"("workspaceId", "ownerId");

-- CreateIndex
CREATE INDEX "MailMessage_mailboxId_threadKey_sentAt_idx" ON "MailMessage"("mailboxId", "threadKey", "sentAt");

-- CreateIndex
CREATE INDEX "MailMessage_workspaceId_messageId_idx" ON "MailMessage"("workspaceId", "messageId");

-- CreateIndex
CREATE INDEX "MailMessage_mailboxId_sentAt_idx" ON "MailMessage"("mailboxId", "sentAt");

-- CreateIndex
CREATE INDEX "MailMessage_people_idx" ON "MailMessage" USING GIN ("people");

-- CreateIndex
CREATE UNIQUE INDEX "MailMessage_mailboxId_outsideId_key" ON "MailMessage"("mailboxId", "outsideId");

-- CreateIndex
CREATE UNIQUE INDEX "MailThread_mailboxId_threadKey_key" ON "MailThread"("mailboxId", "threadKey");

-- CreateIndex
CREATE UNIQUE INDEX "MailDraft_outboxId_key" ON "MailDraft"("outboxId");

-- CreateIndex
CREATE INDEX "MailDraft_workspaceId_userId_idx" ON "MailDraft"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "MailDraft_mailboxId_idx" ON "MailDraft"("mailboxId");

-- CreateIndex
CREATE INDEX "OutsideCalendar_workspaceId_userId_idx" ON "OutsideCalendar"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "OutsideCalendar_accountId_outsideId_key" ON "OutsideCalendar"("accountId", "outsideId");

-- CreateIndex
CREATE INDEX "BusyTime_workspaceId_userId_startsAt_idx" ON "BusyTime"("workspaceId", "userId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "BusyTime_calendarId_outsideId_key" ON "BusyTime"("calendarId", "outsideId");

-- CreateIndex
CREATE INDEX "EventCopy_calendarId_outsideId_idx" ON "EventCopy"("calendarId", "outsideId");

-- CreateIndex
CREATE UNIQUE INDEX "EventCopy_eventId_userId_key" ON "EventCopy"("eventId", "userId");

-- AddForeignKey
ALTER TABLE "IntakeBox" ADD CONSTRAINT "IntakeBox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalConnection" ADD CONSTRAINT "PortalConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingLink" ADD CONSTRAINT "BookingLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingSource" ADD CONSTRAINT "ListingSource_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingItem" ADD CONSTRAINT "ListingItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingItem" ADD CONSTRAINT "ListingItem_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ListingSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingItem" ADD CONSTRAINT "ListingItem_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingRun" ADD CONSTRAINT "ListingRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingRun" ADD CONSTRAINT "ListingRun_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ListingSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutsideAccount" ADD CONSTRAINT "OutsideAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mailbox" ADD CONSTRAINT "Mailbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mailbox" ADD CONSTRAINT "Mailbox_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "OutsideAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailMessage" ADD CONSTRAINT "MailMessage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailMessage" ADD CONSTRAINT "MailMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailThread" ADD CONSTRAINT "MailThread_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailDraft" ADD CONSTRAINT "MailDraft_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutsideCalendar" ADD CONSTRAINT "OutsideCalendar_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutsideCalendar" ADD CONSTRAINT "OutsideCalendar_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "OutsideAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusyTime" ADD CONSTRAINT "BusyTime_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusyTime" ADD CONSTRAINT "BusyTime_calendarId_fkey" FOREIGN KEY ("calendarId") REFERENCES "OutsideCalendar"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventCopy" ADD CONSTRAINT "EventCopy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
