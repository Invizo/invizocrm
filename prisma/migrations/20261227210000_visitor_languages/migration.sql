-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "language" TEXT;

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "language" TEXT;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "visitorLanguages" TEXT[] DEFAULT ARRAY['en']::TEXT[];

