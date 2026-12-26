-- AlterTable
ALTER TABLE "OutboxMessage" ADD COLUMN     "channelNumberId" TEXT;

SELECT separate_workspaces();
