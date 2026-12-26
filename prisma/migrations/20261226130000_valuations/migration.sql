-- AlterTable
ALTER TABLE "AgentSchedule" ADD COLUMN     "valuationMinutes" INTEGER NOT NULL DEFAULT 60;

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "visit" JSONB;

-- AlterTable
ALTER TABLE "Membership" ADD COLUMN     "valuationAreas" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "valuationTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "valuesHomes" BOOLEAN NOT NULL DEFAULT false;

SELECT separate_workspaces();
