import { SupportSettingsForm } from "@/components/invizo/support/support-settings-form";
import { WebsiteArchiveCard, WebsiteIdentityCard } from "@/components/invizo/support/website-identity-card";
import { getT } from "@/lib/i18n/server";
import { openSection } from "@/lib/support/manage";
import { getSettings } from "@/lib/support/settings";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("settingsWsTitle") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { context, permissions, website, tenant } = await openSection((await params).id, "settings");
  return (
    <SupportSettingsForm
      key={website.id}
      websiteId={website.id}
      websiteName={website.name}
      settings={await getSettings(tenant)}
      canEdit={permissions.editSettings}
      identity={
        <WebsiteIdentityCard
          key={website.id}
          websiteId={website.id}
          name={website.name}
          slug={website.slug}
          workspaceSlug={context.workspace.slug}
          canEdit={permissions.editSettings}
        />
      }
      archive={
        permissions.manageWebsites ? <WebsiteArchiveCard websiteId={website.id} name={website.name} archived={false} /> : null
      }
    />
  );
}
