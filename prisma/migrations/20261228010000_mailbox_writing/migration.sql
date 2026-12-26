-- AlterTable
ALTER TABLE "MailDraft" ADD COLUMN     "forward" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Mailbox" ADD COLUMN     "signature" TEXT NOT NULL DEFAULT '';

