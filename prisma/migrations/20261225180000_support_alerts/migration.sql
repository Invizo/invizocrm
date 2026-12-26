CREATE TABLE "SupportAlertSent" (
    "workspaceId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportAlertSent_pkey" PRIMARY KEY ("ticketId","userId","event")
);

ALTER TABLE "SupportAlertSent" ADD CONSTRAINT "SupportAlertSent_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
