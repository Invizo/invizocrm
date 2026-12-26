import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { DataSettings } from "@/components/settings/data-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Data" };

export default async function DataPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return <DataSettings />;
}
