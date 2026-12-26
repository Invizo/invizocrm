-- CreateEnum
CREATE TYPE "StageOutcome" AS ENUM ('OPEN', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'COUNTERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'EXPIRED');

-- AlterTable
ALTER TABLE "Property" ADD COLUMN     "closedOn" DATE;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "step" INTEGER;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "lostReasons" TEXT[] DEFAULT ARRAY['Price too high', 'Chose another home', 'Chose another agency', 'Financing refused', 'No longer moving']::TEXT[];

-- CreateTable
CREATE TABLE "Pipeline" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "checklist" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "Pipeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Stage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "outcome" "StageOutcome" NOT NULL DEFAULT 'OPEN',
    "probability" INTEGER NOT NULL,
    "stuckAfterDays" INTEGER,
    "position" INTEGER NOT NULL,

    CONSTRAINT "Stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Deal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "assignedToId" TEXT,
    "createdById" TEXT,
    "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "collaboratorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "custom" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "name" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "stageSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "propertyId" TEXT,
    "value" DECIMAL(14,2),
    "currency" TEXT NOT NULL,
    "closeOn" DATE,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "finalPrice" DECIMAL(14,2),
    "closedOn" DATE,
    "lostReason" TEXT,

    CONSTRAINT "Deal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DealContact" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "part" TEXT NOT NULL,

    CONSTRAINT "DealContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "answersId" TEXT,
    "side" TEXT NOT NULL DEFAULT 'buyer',
    "status" "OfferStatus" NOT NULL DEFAULT 'DRAFT',
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "contactId" TEXT,
    "offeredOn" DATE NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "remindedAt" TIMESTAMP(3),
    "conditions" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Commission" (
    "dealId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "rate" DECIMAL(6,3),
    "amount" DECIMAL(14,2),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Commission_pkey" PRIMARY KEY ("dealId")
);

-- CreateTable
CREATE TABLE "CommissionShare" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT,
    "percent" DECIMAL(6,3) NOT NULL,
    "paidAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "paidOn" DATE,
    "position" INTEGER NOT NULL,

    CONSTRAINT "CommissionShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Pipeline_workspaceId_position_idx" ON "Pipeline"("workspaceId", "position");

-- CreateIndex
CREATE INDEX "Stage_workspaceId_pipelineId_position_idx" ON "Stage"("workspaceId", "pipelineId", "position");

-- CreateIndex
CREATE INDEX "Deal_workspaceId_stageId_stageSince_idx" ON "Deal"("workspaceId", "stageId", "stageSince");

-- CreateIndex
CREATE INDEX "Deal_workspaceId_assignedToId_idx" ON "Deal"("workspaceId", "assignedToId");

-- CreateIndex
CREATE INDEX "Deal_workspaceId_propertyId_idx" ON "Deal"("workspaceId", "propertyId");

-- CreateIndex
CREATE INDEX "Deal_agentIds_idx" ON "Deal" USING GIN ("agentIds");

-- CreateIndex
CREATE INDEX "Deal_teamIds_idx" ON "Deal" USING GIN ("teamIds");

-- CreateIndex
CREATE INDEX "Deal_collaboratorIds_idx" ON "Deal" USING GIN ("collaboratorIds");

-- CreateIndex
CREATE INDEX "DealContact_workspaceId_contactId_idx" ON "DealContact"("workspaceId", "contactId");

-- CreateIndex
CREATE UNIQUE INDEX "DealContact_dealId_contactId_part_key" ON "DealContact"("dealId", "contactId", "part");

-- CreateIndex
CREATE INDEX "Offer_workspaceId_dealId_createdAt_idx" ON "Offer"("workspaceId", "dealId", "createdAt");

-- CreateIndex
CREATE INDEX "Offer_workspaceId_contactId_idx" ON "Offer"("workspaceId", "contactId");

-- CreateIndex
CREATE INDEX "Offer_status_expiresAt_idx" ON "Offer"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "Commission_workspaceId_idx" ON "Commission"("workspaceId");

-- CreateIndex
CREATE INDEX "CommissionShare_workspaceId_dealId_position_idx" ON "CommissionShare"("workspaceId", "dealId", "position");

-- CreateIndex
CREATE INDEX "CommissionShare_workspaceId_userId_idx" ON "CommissionShare"("workspaceId", "userId");

-- AddForeignKey
ALTER TABLE "Pipeline" ADD CONSTRAINT "Pipeline_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "Pipeline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "Stage"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealContact" ADD CONSTRAINT "DealContact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealContact" ADD CONSTRAINT "DealContact_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealContact" ADD CONSTRAINT "DealContact_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_answersId_fkey" FOREIGN KEY ("answersId") REFERENCES "Offer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionShare" ADD CONSTRAINT "CommissionShare_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionShare" ADD CONSTRAINT "CommissionShare_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Commission"("dealId") ON DELETE CASCADE ON UPDATE CASCADE;


SELECT separate_workspaces();
