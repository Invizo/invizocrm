import { NoAccess } from "@/components/crm/page-state";
import { SupportWorkspaceSettingsForm } from "@/components/invizo/support/support-workspace-settings-form";
import { getCrmContext } from "@/lib/access/context";
import { aiConsent, listProviders } from "@/lib/ai/providers";
import { I18nProvider } from "@/lib/i18n/client";
import { getMessages, getT } from "@/lib/i18n/server";
import { supportMember } from "@/lib/support/access";
import { workspaceSupportSettings } from "@/lib/support/effective-settings";
import { listEndpoints } from "@/lib/support/event-endpoints";
import { canOpenSupportPage } from "@/lib/support/permissions";
import { listMacros } from "@/lib/support/settings";
import { translationAvailability } from "@/lib/support/translate";
import { getWebsites } from "@/lib/support/websites";

export async function generateMetadata() {
  return { title: (await getT("shell"))("navSupportSettings") };
}

export default async function Page() {
  const context = await getCrmContext();
  const member = await supportMember(context);
  if (!member || !canOpenSupportPage(member.permissions, "/settings/support")) return <NoAccess />;
  const { workspaceId, db } = context;
  const { permissions, isAdmin } = member;
  const [messages, settings, availability, consent, providers, replies, websites, own, endpoints] = await Promise.all([
    getMessages(["support", "supportAdmin"]),
    workspaceSupportSettings(workspaceId),
    translationAvailability(workspaceId),
    aiConsent(workspaceId),
    // Keys never leave the server; only an administrator sees which services are set up.
    isAdmin ? listProviders(workspaceId) : null,
    listMacros(workspaceId),
    getWebsites(workspaceId),
    db.supportSettings.findMany({
      where: { workspaceId },
      select: { websiteId: true, firstReplyMinutes: true, resolutionMinutes: true, businessHours: true, translateCustom: true },
    }),
    // Addresses and secrets stay on the server for someone who cannot edit settings.
    permissions.editSettings ? listEndpoints(workspaceId) : null,
  ]);
  const live = new Set(websites.filter((website) => !website.archived).map((website) => website.id));
  const rows = own.filter((row) => live.has(row.websiteId));
  return (
    <I18nProvider messages={messages}>
      <div className="support-manage">
        <SupportWorkspaceSettingsForm
          settings={settings}
          availability={availability}
          aiConsent={consent}
          providers={providers}
          replies={replies}
          websites={websites.map(({ id, name, archived }) => ({ id, name: archived ? `${name} (archived)` : name }))}
          custom={{
            hours: rows.filter((row) => row.businessHours !== null).length,
            targets: rows.filter((row) => row.firstReplyMinutes !== null).length,
            resolution: rows.filter((row) => row.resolutionMinutes !== null).length,
            translation: rows.filter((row) => row.translateCustom).length,
          }}
          endpoints={endpoints}
          canEdit={permissions.editSettings}
          canEditReplies={permissions.editMacros}
        />
      </div>
    </I18nProvider>
  );
}
