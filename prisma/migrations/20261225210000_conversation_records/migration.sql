-- Homes sent as cards in a conversation.
ALTER TABLE "SupportMessage" ADD COLUMN "propertyIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- The website whose chat the public listing pages show.
ALTER TABLE "SupportWorkspaceSettings" ADD COLUMN "listingWebsiteId" INTEGER;
ALTER TABLE "SupportWorkspaceSettings" ADD CONSTRAINT "SupportWorkspaceSettings_listingWebsiteId_fkey" FOREIGN KEY ("listingWebsiteId") REFERENCES "Website"("id") ON DELETE SET NULL ON UPDATE CASCADE;
