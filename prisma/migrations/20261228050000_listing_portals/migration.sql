-- CreateTable
CREATE TABLE "ListingPortal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "sourced" BOOLEAN NOT NULL DEFAULT false,
    "testedAt" TIMESTAMP(3),
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "ending" BOOLEAN NOT NULL DEFAULT false,
    "busyUntil" TIMESTAMP(3),
    "waitUntil" TIMESTAMP(3),
    "tries" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "failingSince" TIMESTAMP(3),
    "comparedAt" TIMESTAMP(3),
    "others" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListingPortal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PortalListing" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "portalId" TEXT NOT NULL,
    "propertyId" TEXT,
    "ref" TEXT NOT NULL,
    "off" BOOLEAN NOT NULL DEFAULT false,
    "there" BOOLEAN NOT NULL DEFAULT false,
    "sent" TEXT,
    "refused" TEXT,
    "message" TEXT,
    "answeredAt" TIMESTAMP(3),
    "url" TEXT,
    "difference" JSONB,

    CONSTRAINT "PortalListing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ListingPortal_workspaceId_idx" ON "ListingPortal"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ListingPortal_teamId_adapter_key" ON "ListingPortal"("teamId", "adapter");

-- CreateIndex
CREATE INDEX "PortalListing_workspaceId_propertyId_idx" ON "PortalListing"("workspaceId", "propertyId");

-- CreateIndex
CREATE UNIQUE INDEX "PortalListing_portalId_ref_key" ON "PortalListing"("portalId", "ref");

-- AddForeignKey
ALTER TABLE "ListingPortal" ADD CONSTRAINT "ListingPortal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingPortal" ADD CONSTRAINT "ListingPortal_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalListing" ADD CONSTRAINT "PortalListing_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalListing" ADD CONSTRAINT "PortalListing_portalId_fkey" FOREIGN KEY ("portalId") REFERENCES "ListingPortal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalListing" ADD CONSTRAINT "PortalListing_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE SET NULL ON UPDATE CASCADE;

SELECT separate_workspaces();
