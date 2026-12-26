-- AlterTable
ALTER TABLE "Membership" ADD COLUMN     "today" JSONB;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "resultsFigures" JSONB,
ADD COLUMN     "resultsGoal" JSONB;

SELECT separate_workspaces();
