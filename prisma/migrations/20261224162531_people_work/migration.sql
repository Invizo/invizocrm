-- CreateEnum
CREATE TYPE "LeadRule" AS ENUM ('NEXT_IN_TURN', 'BY_AREA', 'UNASSIGNED');

-- CreateEnum
CREATE TYPE "ConsentChannel" AS ENUM ('EMAIL', 'CALL', 'AI_CALL', 'TEXT');

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "importId" TEXT;

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "importId" TEXT;

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "importId" TEXT;

-- CreateTable
CREATE TABLE "LeadRules" (
    "workspaceId" TEXT NOT NULL,
    "rule" "LeadRule" NOT NULL DEFAULT 'UNASSIGNED',
    "agentIds" TEXT[],
    "areas" JSONB NOT NULL DEFAULT '{}',
    "lastAgentId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadRules_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "recordLabel" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Consent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "channel" "ConsentChannel" NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "source" TEXT NOT NULL,
    "wording" TEXT,
    "byName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockedAddress" (
    "workspaceId" TEXT NOT NULL,
    "channel" "ConsentChannel" NOT NULL,
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockedAddress_pkey" PRIMARY KEY ("workspaceId","channel","value")
);

-- CreateTable
CREATE TABLE "Note" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "mentionIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Import" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "created" INTEGER NOT NULL,
    "refused" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "Import_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_workspaceId_userId_readAt_createdAt_idx" ON "Notification"("workspaceId", "userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_workspaceId_recordType_recordId_idx" ON "Notification"("workspaceId", "recordType", "recordId");

-- CreateIndex
CREATE INDEX "Consent_workspaceId_recordType_recordId_channel_createdAt_idx" ON "Consent"("workspaceId", "recordType", "recordId", "channel", "createdAt");

-- CreateIndex
CREATE INDEX "Note_workspaceId_recordType_recordId_createdAt_idx" ON "Note"("workspaceId", "recordType", "recordId", "createdAt");

-- CreateIndex
CREATE INDEX "Import_workspaceId_createdAt_idx" ON "Import"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "LeadRules" ADD CONSTRAINT "LeadRules_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consent" ADD CONSTRAINT "Consent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockedAddress" ADD CONSTRAINT "BlockedAddress_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Import" ADD CONSTRAINT "Import_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Imported records are looked up when an import is undone.
CREATE INDEX "Lead_importId_idx" ON "Lead" ("importId") WHERE "importId" IS NOT NULL;
CREATE INDEX "Contact_importId_idx" ON "Contact" ("importId") WHERE "importId" IS NOT NULL;
CREATE INDEX "Company_importId_idx" ON "Company" ("importId") WHERE "importId" IS NOT NULL;

-- Consent is a log: it can be added to and read. Erasing a person removes it through the owner's function.
SELECT separate_workspaces();
