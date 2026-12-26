-- CreateTable
CREATE TABLE "Move" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "skipKnown" BOOLEAN NOT NULL DEFAULT true,
    "withoutLinks" BOOLEAN NOT NULL DEFAULT false,
    "stages" JSONB NOT NULL DEFAULT '{}',
    "report" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "Move_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoveFile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "moveId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "headers" TEXT[],
    "matching" JSONB NOT NULL,
    "rows" JSONB NOT NULL,
    "total" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MoveFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoveRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "moveId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "oldId" TEXT,

    CONSTRAINT "MoveRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedMatching" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "columns" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedMatching_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Move_workspaceId_createdAt_idx" ON "Move"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "MoveFile_workspaceId_moveId_idx" ON "MoveFile"("workspaceId", "moveId");

-- CreateIndex
CREATE INDEX "MoveRecord_workspaceId_moveId_idx" ON "MoveRecord"("workspaceId", "moveId");

-- CreateIndex
CREATE INDEX "MoveRecord_workspaceId_product_oldId_idx" ON "MoveRecord"("workspaceId", "product", "oldId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedMatching_workspaceId_kind_name_key" ON "SavedMatching"("workspaceId", "kind", "name");

-- AddForeignKey
ALTER TABLE "Move" ADD CONSTRAINT "Move_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoveFile" ADD CONSTRAINT "MoveFile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoveFile" ADD CONSTRAINT "MoveFile_moveId_fkey" FOREIGN KEY ("moveId") REFERENCES "Move"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoveRecord" ADD CONSTRAINT "MoveRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoveRecord" ADD CONSTRAINT "MoveRecord_moveId_fkey" FOREIGN KEY ("moveId") REFERENCES "Move"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedMatching" ADD CONSTRAINT "SavedMatching_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
