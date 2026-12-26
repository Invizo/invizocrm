import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { SessionsSettings } from "@/components/settings/sessions-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Open sessions" };

export default async function SessionsSettingsPage() {
  if (!maySettings((await getCrmContext()).access, "signIn")) return <NoAccess />;
  return <SessionsSettings />;
}
