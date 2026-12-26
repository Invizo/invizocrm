-- AlterTable
ALTER TABLE "SupportWidget" ADD COLUMN     "loadedAt" TIMESTAMP(3),
ADD COLUMN     "loadedOn" TEXT,
ADD COLUMN     "refusedAt" TIMESTAMP(3),
ADD COLUMN     "refusedOn" TEXT;

