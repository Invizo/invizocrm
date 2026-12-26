import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { ExampleRecords } from "@/components/settings/example-records";
import { WorkspaceSettings } from "@/components/settings/workspace-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { workspaceDb } from "@/lib/db";
import { isVisitorLanguage } from "@/lib/i18n/locales";
import { countryChoices, currencyChoices, postalCodeFirstIn, timeZoneChoices, weekStartOf } from "@/lib/regions";
import { hasExamples } from "@/lib/workspace/examples";

export const metadata: Metadata = { title: "Workspace" };

export default async function WorkspaceSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  const { name, country, currency, timeZone, areaUnit } = context.workspace;
  const { remindAgents, remindContacts, visitorLanguages } = await workspaceDb(context.workspaceId).workspace.findUniqueOrThrow({
    where: { id: context.workspaceId },
  });
  return (
    <>
      <WorkspaceSettings
        initial={{
          name,
          country,
          currency,
          timeZone,
          areaUnit,
          weekStart: weekStartOf(context.workspace),
          postalCodeFirst: postalCodeFirstIn(context.workspace),
          remindAgents,
          remindContacts,
          visitorLanguages: visitorLanguages.filter(isVisitorLanguage),
        }}
        choices={{ countries: countryChoices(), currencies: currencyChoices(), timeZones: timeZoneChoices() }}
      />
      <ExampleRecords there={await hasExamples(context.workspaceId)} />
    </>
  );
}
