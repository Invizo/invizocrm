import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { JobsSettings } from "@/components/settings/jobs-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Failed jobs" };

export default async function JobsSettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "jobs")) return <NoAccess />;
  return <JobsSettings />;
}
