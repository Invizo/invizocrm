import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { OutboxSettings } from "@/components/settings/outbox-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Outbox" };

export default async function OutboxSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "jobs")) return <NoAccess />;
  return <OutboxSettings />;
}
