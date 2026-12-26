import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { EmailSettings } from "@/components/settings/email-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Email" };

export default async function EmailSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return <EmailSettings />;
}
