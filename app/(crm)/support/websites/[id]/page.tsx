import { WebsiteArchiveCard } from "@/components/invizo/support/website-identity-card";
import { WebsiteOverview } from "@/components/invizo/support/website-manage";
import { getT } from "@/lib/i18n/server";
import { openSection } from "@/lib/support/manage";
import { loadWebsiteOverview } from "@/lib/support/websites";

export async function generateMetadata() {
  return { title: (await getT("shell"))("navWebsites") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { context, workspaceId, website, sections } = await openSection((await params).id, "overview");
  // Only the person who may restore it opens an archived website, and restoring is all that is left to do there.
  if (website.archived) return <WebsiteArchiveCard websiteId={website.id} name={website.name} archived />;
  const [{ websites }, articles] = await Promise.all([
    loadWebsiteOverview(workspaceId),
    context.db.helpArticle.count({ where: { workspaceId, websiteId: website.id, status: "PUBLISHED" } }),
  ]);
  const row = websites.find((entry) => entry.id === website.id)!;
  return (
    <WebsiteOverview
      key={website.id}
      website={{
        id: website.id,
        name: website.name,
        archived: website.archived,
        widgetUsed: row.widgetUsed,
        botOn: row.botOn,
        open: row.open,
        articles,
        responsible: row.responsible.map((member) => member.name),
      }}
      open={sections.map((section) => section.id)}
    />
  );
}
