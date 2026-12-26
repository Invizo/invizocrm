-- AI app access: the workspace setting, a person's connections and what each one called.
-- AlterTable
ALTER TABLE "ChangeEntry" ADD COLUMN     "via" TEXT;

-- CreateTable
CREATE TABLE "AppAccess" (
    "workspaceId" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL DEFAULT false,
    "roleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppAccess_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "AppConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'key',
    "keyHash" TEXT,
    "keyEnd" TEXT,
    "clientId" TEXT,
    "mayChange" BOOLEAN NOT NULL DEFAULT false,
    "method" "SignInMethod" NOT NULL DEFAULT 'PASSWORD',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedById" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppCall" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "recordType" TEXT,
    "recordId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AppConnection_keyHash_key" ON "AppConnection"("keyHash");

-- CreateIndex
CREATE INDEX "AppConnection_workspaceId_userId_idx" ON "AppConnection"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "AppConnection_workspaceId_clientId_userId_idx" ON "AppConnection"("workspaceId", "clientId", "userId");

-- CreateIndex
CREATE INDEX "AppCall_workspaceId_connectionId_createdAt_idx" ON "AppCall"("workspaceId", "connectionId", "createdAt");

-- CreateIndex
CREATE INDEX "AppCall_createdAt_idx" ON "AppCall"("createdAt");

-- AddForeignKey
ALTER TABLE "AppAccess" ADD CONSTRAINT "AppAccess_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppConnection" ADD CONSTRAINT "AppConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppConnection" ADD CONSTRAINT "AppConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppCall" ADD CONSTRAINT "AppCall_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AppConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
