-- CreateEnum
CREATE TYPE "PropertyStatus" AS ENUM ('DRAFT', 'ACTIVE', 'UNDER_OFFER', 'SOLD', 'RENTED', 'WITHDRAWN', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PropertyPurpose" AS ENUM ('SALE', 'RENT');

-- CreateEnum
CREATE TYPE "RequestStatus" AS ENUM ('OPEN', 'PAUSED', 'CLOSED');

-- CreateEnum
CREATE TYPE "MatchState" AS ENUM ('NEW', 'SUGGESTED', 'INTERESTED', 'VIEWING', 'DECLINED');

-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('VIEWING', 'VALUATION', 'OPEN_HOUSE', 'MEETING');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('PLANNED', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH');

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "remindAgents" INTEGER[] DEFAULT ARRAY[60]::INTEGER[],
ADD COLUMN     "remindContacts" INTEGER[] DEFAULT ARRAY[1440]::INTEGER[];

-- CreateTable
CREATE TABLE "Property" (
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
    "status" "PropertyStatus" NOT NULL DEFAULT 'DRAFT',
    "purpose" "PropertyPurpose" NOT NULL DEFAULT 'SALE',
    "type" TEXT,
    "price" DECIMAL(14,2),
    "currency" TEXT NOT NULL,
    "area" TEXT,
    "city" TEXT,
    "postalCode" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "hideAddress" BOOLEAN NOT NULL DEFAULT false,
    "bedrooms" INTEGER,
    "bathrooms" INTEGER,
    "interiorSize" INTEGER,
    "lotSize" INTEGER,
    "floor" INTEGER,
    "yearBuilt" INTEGER,
    "energyRating" TEXT,
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" TEXT,
    "listingNumber" TEXT,
    "ownerIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "importId" TEXT,
    "publicSlug" TEXT,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Property_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyChange" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "from" TEXT,
    "to" TEXT,
    "byName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PropertyChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyPhoto" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT,
    "floorPlan" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PropertyPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Request" (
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
    "contactId" TEXT NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'OPEN',
    "purpose" "PropertyPurpose" NOT NULL DEFAULT 'SALE',
    "types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "areas" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priceMin" DECIMAL(14,2),
    "priceMax" DECIMAL(14,2),
    "sizeMin" INTEGER,
    "sizeMax" INTEGER,
    "bedroomsMin" INTEGER,
    "bathroomsMin" INTEGER,
    "mustHave" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "moveDate" DATE,
    "financing" TEXT,
    "notes" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "Request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Match" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "details" JSONB NOT NULL,
    "state" "MatchState" NOT NULL DEFAULT 'NEW',
    "reason" TEXT,
    "declinedAt" JSONB,
    "returned" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Match_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentSchedule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "hours" JSONB NOT NULL,
    "bufferMinutes" INTEGER NOT NULL DEFAULT 30,
    "viewingMinutes" INTEGER NOT NULL DEFAULT 30,
    "noticeMinutes" INTEGER NOT NULL DEFAULT 120,

    CONSTRAINT "AgentSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DayOff" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "from" DATE NOT NULL,
    "to" DATE NOT NULL,
    "reason" TEXT,

    CONSTRAINT "DayOff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT,
    "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "collaboratorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "type" "EventType" NOT NULL,
    "status" "EventStatus" NOT NULL DEFAULT 'PLANNED',
    "name" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "timeZone" TEXT NOT NULL,
    "place" TEXT,
    "notes" TEXT,
    "agentIds" TEXT[],
    "contactIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "leadId" TEXT,
    "propertyId" TEXT,
    "dealId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'person',
    "requestKey" TEXT,
    "cancelledBy" TEXT,
    "interest" INTEGER,
    "feedback" TEXT,
    "feedbackAt" TIMESTAMP(3),
    "feedbackById" TEXT,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,

    CONSTRAINT "EventLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventReminder" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "minutes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "assignedToId" TEXT,
    "createdById" TEXT,
    "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "collaboratorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'task',
    "dueAt" TIMESTAMP(3),
    "priority" "TaskPriority" NOT NULL DEFAULT 'NORMAL',
    "notes" TEXT,
    "doneAt" TIMESTAMP(3),
    "recordType" TEXT,
    "recordId" TEXT,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CallLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "assignedToId" TEXT,
    "createdById" TEXT,
    "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "collaboratorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "recordType" TEXT,
    "recordId" TEXT,
    "phone" TEXT,
    "direction" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "seconds" INTEGER,
    "result" TEXT NOT NULL,
    "note" TEXT,
    "source" TEXT NOT NULL DEFAULT 'person',

    CONSTRAINT "CallLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Property_publicSlug_key" ON "Property"("publicSlug");

-- CreateIndex
CREATE INDEX "Property_workspaceId_createdAt_idx" ON "Property"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Property_workspaceId_status_purpose_idx" ON "Property"("workspaceId", "status", "purpose");

-- CreateIndex
CREATE INDEX "Property_workspaceId_assignedToId_idx" ON "Property"("workspaceId", "assignedToId");

-- CreateIndex
CREATE INDEX "Property_ownerIds_idx" ON "Property" USING GIN ("ownerIds");

-- CreateIndex
CREATE INDEX "Property_teamIds_idx" ON "Property" USING GIN ("teamIds");

-- CreateIndex
CREATE INDEX "Property_collaboratorIds_idx" ON "Property" USING GIN ("collaboratorIds");

-- CreateIndex
CREATE INDEX "PropertyChange_workspaceId_propertyId_createdAt_idx" ON "PropertyChange"("workspaceId", "propertyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyPhoto_fileId_key" ON "PropertyPhoto"("fileId");

-- CreateIndex
CREATE INDEX "PropertyPhoto_workspaceId_propertyId_position_idx" ON "PropertyPhoto"("workspaceId", "propertyId", "position");

-- CreateIndex
CREATE INDEX "Request_workspaceId_status_idx" ON "Request"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "Request_workspaceId_contactId_idx" ON "Request"("workspaceId", "contactId");

-- CreateIndex
CREATE INDEX "Request_workspaceId_assignedToId_idx" ON "Request"("workspaceId", "assignedToId");

-- CreateIndex
CREATE INDEX "Request_teamIds_idx" ON "Request" USING GIN ("teamIds");

-- CreateIndex
CREATE INDEX "Request_collaboratorIds_idx" ON "Request" USING GIN ("collaboratorIds");

-- CreateIndex
CREATE INDEX "Match_workspaceId_propertyId_idx" ON "Match"("workspaceId", "propertyId");

-- CreateIndex
CREATE UNIQUE INDEX "Match_requestId_propertyId_key" ON "Match"("requestId", "propertyId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSchedule_workspaceId_userId_key" ON "AgentSchedule"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "DayOff_workspaceId_userId_to_idx" ON "DayOff"("workspaceId", "userId", "to");

-- CreateIndex
CREATE INDEX "Event_workspaceId_startsAt_idx" ON "Event"("workspaceId", "startsAt");

-- CreateIndex
CREATE INDEX "Event_workspaceId_propertyId_idx" ON "Event"("workspaceId", "propertyId");

-- CreateIndex
CREATE INDEX "Event_agentIds_idx" ON "Event" USING GIN ("agentIds");

-- CreateIndex
CREATE INDEX "Event_contactIds_idx" ON "Event" USING GIN ("contactIds");

-- CreateIndex
CREATE UNIQUE INDEX "Event_workspaceId_requestKey_key" ON "Event"("workspaceId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "EventLink_tokenHash_key" ON "EventLink"("tokenHash");

-- CreateIndex
CREATE INDEX "EventLink_workspaceId_eventId_idx" ON "EventLink"("workspaceId", "eventId");

-- CreateIndex
CREATE INDEX "EventReminder_workspaceId_idx" ON "EventReminder"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "EventReminder_eventId_person_startsAt_minutes_key" ON "EventReminder"("eventId", "person", "startsAt", "minutes");

-- CreateIndex
CREATE INDEX "Task_workspaceId_assignedToId_doneAt_dueAt_idx" ON "Task"("workspaceId", "assignedToId", "doneAt", "dueAt");

-- CreateIndex
CREATE INDEX "Task_workspaceId_recordType_recordId_idx" ON "Task"("workspaceId", "recordType", "recordId");

-- CreateIndex
CREATE INDEX "CallLog_workspaceId_startedAt_idx" ON "CallLog"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "CallLog_workspaceId_recordType_recordId_idx" ON "CallLog"("workspaceId", "recordType", "recordId");

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyChange" ADD CONSTRAINT "PropertyChange_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyChange" ADD CONSTRAINT "PropertyChange_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyPhoto" ADD CONSTRAINT "PropertyPhoto_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyPhoto" ADD CONSTRAINT "PropertyPhoto_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyPhoto" ADD CONSTRAINT "PropertyPhoto_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Request" ADD CONSTRAINT "Request_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Request" ADD CONSTRAINT "Request_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "Request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentSchedule" ADD CONSTRAINT "AgentSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayOff" ADD CONSTRAINT "DayOff_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventLink" ADD CONSTRAINT "EventLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventLink" ADD CONSTRAINT "EventLink_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventReminder" ADD CONSTRAINT "EventReminder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventReminder" ADD CONSTRAINT "EventReminder_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallLog" ADD CONSTRAINT "CallLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


SELECT separate_workspaces();
