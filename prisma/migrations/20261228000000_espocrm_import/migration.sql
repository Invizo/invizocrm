-- CreateTable
CREATE TABLE "EspoConnection" (
    "workspaceId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "found" JSONB,
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EspoConnection_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "EspoRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'running',
    "problem" TEXT,
    "step" INTEGER NOT NULL DEFAULT 0,
    "offset" INTEGER NOT NULL DEFAULT 0,
    "only" JSONB,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "startedById" TEXT NOT NULL,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "beatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "EspoRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EspoRecord" (
    "workspaceId" TEXT NOT NULL,
    "oldType" TEXT NOT NULL,
    "oldId" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "digests" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EspoRecord_pkey" PRIMARY KEY ("workspaceId","oldType","oldId")
);

-- CreateTable
CREATE TABLE "EspoProblem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "oldType" TEXT NOT NULL,
    "oldId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "EspoProblem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EspoRun_workspaceId_startedAt_idx" ON "EspoRun"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "EspoRun_state_beatAt_idx" ON "EspoRun"("state", "beatAt");

-- CreateIndex
CREATE INDEX "EspoRecord_workspaceId_recordType_recordId_idx" ON "EspoRecord"("workspaceId", "recordType", "recordId");

-- CreateIndex
CREATE INDEX "EspoProblem_workspaceId_idx" ON "EspoProblem"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "EspoProblem_runId_oldType_oldId_key" ON "EspoProblem"("runId", "oldType", "oldId");

-- AddForeignKey
ALTER TABLE "EspoConnection" ADD CONSTRAINT "EspoConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EspoRun" ADD CONSTRAINT "EspoRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EspoRecord" ADD CONSTRAINT "EspoRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EspoProblem" ADD CONSTRAINT "EspoProblem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EspoProblem" ADD CONSTRAINT "EspoProblem_runId_fkey" FOREIGN KEY ("runId") REFERENCES "EspoRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
