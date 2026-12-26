import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { HealthSettings } from "@/components/settings/health-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Health" };

export default async function HealthPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "jobs")) return <NoAccess />;
  return <HealthSettings />;
}
