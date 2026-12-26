import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { ChannelsSettings } from "@/components/settings/channels-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { countryChoices } from "@/lib/regions";

export const metadata: Metadata = { title: "WhatsApp and SMS" };

export default async function ChannelsSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return <ChannelsSettings countries={countryChoices()} />;
}
