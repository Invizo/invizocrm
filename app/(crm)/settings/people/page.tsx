import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { PeopleSettings } from "@/components/settings/people-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "People" };

export default async function PeopleSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "people")) return <NoAccess />;
  return <PeopleSettings />;
}
