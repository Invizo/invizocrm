import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { TeamsSettings } from "@/components/settings/teams-settings";
import { I18nProvider } from "@/lib/i18n/client";
import { getMessages } from "@/lib/i18n/server";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Teams" };

export default async function TeamsSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "people")) return <NoAccess />;
  // The opening hours of a branch use the fields of the support settings.
  return (
    <I18nProvider messages={await getMessages(["supportAdmin"])}>
      <TeamsSettings />
    </I18nProvider>
  );
}
