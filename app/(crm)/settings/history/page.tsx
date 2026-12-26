import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { HistorySettings } from "@/components/settings/history-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Change history" };

export default async function HistorySettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "history")) return <NoAccess />;
  return <HistorySettings />;
}
