import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { PortalSettings } from "@/components/settings/portal-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Portals" };

export default async function PortalsPage() {
  const { access } = await getCrmContext();
  return maySettings(access, "workspace") ? <PortalSettings /> : <NoAccess />;
}
