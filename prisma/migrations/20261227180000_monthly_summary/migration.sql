-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "summaryUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

SELECT separate_workspaces();
