import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { RolesSettings } from "@/components/settings/roles-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Roles" };

export default async function RolesSettingsPage() {
  if (!maySettings((await getCrmContext()).access, "roles")) return <NoAccess />;
  return <RolesSettings />;
}
