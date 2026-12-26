import { WebsitesView } from "@/components/invizo/support/websites-view";
import { getT } from "@/lib/i18n/server";
import { workspaceDb } from "@/lib/db";
import { listingWebsite } from "@/lib/support/listing-chat";
import { supportPage } from "@/lib/support/manage";
import { websiteSections } from "@/lib/support/permissions";
import { loadWebsiteOverview } from "@/lib/support/websites";

export async function generateMetadata() {
  return { title: (await getT("shell"))("navWebsites") };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ add?: string | string[] }> }) {
  const { workspaceId, permissions } = await supportPage("/support/websites");
  const [{ websites }, listing] = await Promise.all([
    loadWebsiteOverview(workspaceId),
    listingWebsite(workspaceDb(workspaceId), workspaceId),
  ]);
  return (
    <WebsitesView
      canEdit={permissions.manageWebsites}
      listing={listing}
      startAdding={permissions.manageWebsites && (await searchParams).add === "1"}
      websites={websites.map(({ id, name, url, archived, widgetUsed, botOn, open, responsible }) => ({
        id,
        name,
        url,
        archived,
        widgetUsed,
        botOn,
        open,
        responsible,
        manage: websiteSections(permissions, { id, archived }).length > 0,
      }))}
    />
  );
}
