-- AlterTable
ALTER TABLE "Import" ADD COLUMN     "headers" TEXT[] DEFAULT ARRAY[]::TEXT[];
