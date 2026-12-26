-- AlterTable
ALTER TABLE "SupportBot" DROP COLUMN "modelConsent";

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "aiConsentAt" TIMESTAMP(3),
ADD COLUMN     "aiConsentById" TEXT;

-- CreateTable
CREATE TABLE "WebsiteSlugAlias" (
    "workspaceId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebsiteSlugAlias_pkey" PRIMARY KEY ("workspaceId","slug")
);

-- CreateTable
CREATE TABLE "AiProvider" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseUrl" TEXT,
    "model" TEXT NOT NULL,
    "keyEncrypted" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiProvider_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebsiteSlugAlias_websiteId_idx" ON "WebsiteSlugAlias"("websiteId");

-- CreateIndex
CREATE INDEX "AiProvider_workspaceId_position_idx" ON "AiProvider"("workspaceId", "position");

-- AddForeignKey
ALTER TABLE "WebsiteSlugAlias" ADD CONSTRAINT "WebsiteSlugAlias_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiProvider" ADD CONSTRAINT "AiProvider_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
