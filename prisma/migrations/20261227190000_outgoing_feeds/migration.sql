-- CreateTable
CREATE TABLE "OutgoingFeed" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "layout" JSONB NOT NULL,
    "chosen" JSONB NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "collectedAt" TIMESTAMP(3),
    "collected" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutgoingFeed_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OutgoingFeed_tokenHash_key" ON "OutgoingFeed"("tokenHash");

-- CreateIndex
CREATE INDEX "OutgoingFeed_workspaceId_idx" ON "OutgoingFeed"("workspaceId");

-- AddForeignKey
ALTER TABLE "OutgoingFeed" ADD CONSTRAINT "OutgoingFeed_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
