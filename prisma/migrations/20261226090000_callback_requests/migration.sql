-- AlterTable
ALTER TABLE "EventLink" ADD COLUMN     "leadId" TEXT,
ALTER COLUMN "contactId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CallbackRequest" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER,
    "source" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "wanted" TEXT,
    "reason" TEXT,
    "consentText" TEXT,
    "leadId" TEXT,
    "contactId" TEXT,
    "ticketId" TEXT,
    "propertyId" TEXT,
    "assignedToId" TEXT,
    "taskId" TEXT,
    "requestKey" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "CallbackRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CallbackRequest_taskId_key" ON "CallbackRequest"("taskId");

-- CreateIndex
CREATE INDEX "CallbackRequest_workspaceId_requestedAt_idx" ON "CallbackRequest"("workspaceId", "requestedAt");

-- CreateIndex
CREATE INDEX "CallbackRequest_workspaceId_phone_idx" ON "CallbackRequest"("workspaceId", "phone");

-- CreateIndex
CREATE INDEX "CallbackRequest_ticketId_idx" ON "CallbackRequest"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "CallbackRequest_workspaceId_requestKey_key" ON "CallbackRequest"("workspaceId", "requestKey");

-- AddForeignKey
ALTER TABLE "CallbackRequest" ADD CONSTRAINT "CallbackRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
