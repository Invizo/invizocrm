-- The conversation a viewing was booked from.
ALTER TABLE "Event" ADD COLUMN "ticketId" TEXT;
CREATE INDEX "Event_workspaceId_ticketId_idx" ON "Event"("workspaceId", "ticketId");
