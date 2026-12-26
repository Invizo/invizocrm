-- CreateTable
CREATE TABLE "Branch" (
    "teamId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "hours" JSONB,
    "websiteIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "areas" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Branch_pkey" PRIMARY KEY ("teamId")
);

-- CreateIndex
CREATE INDEX "Branch_workspaceId_idx" ON "Branch"("workspaceId");

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
