import { WebsitePeople } from "@/components/invizo/support/website-manage";
import { getT } from "@/lib/i18n/server";
import { openSection } from "@/lib/support/manage";
import { SUPPORT_LEVEL_LABELS } from "@/lib/support/permissions";
import { loadWebsiteOverview } from "@/lib/support/websites";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("teamPeopleMetaTitle") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { workspaceId, permissions, website } = await openSection((await params).id, "people");
  const { websites, members } = await loadWebsiteOverview(workspaceId);
  const responsible = websites.find((entry) => entry.id === website.id)?.responsible.map((member) => member.id) ?? [];
  return (
    <WebsitePeople
      key={website.id}
      website={{ id: website.id, name: website.name }}
      members={members.map(({ id, name, isAdmin, level }) => ({
        id,
        name,
        role: isAdmin || !level ? "Administrator" : SUPPORT_LEVEL_LABELS[level],
      }))}
      responsible={responsible}
      canOpenTeam={permissions.viewWorkload}
    />
  );
}
