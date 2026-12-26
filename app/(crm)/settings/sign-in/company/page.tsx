import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { CompanySettings } from "@/components/settings/company-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Company account" };

export default async function CompanySettingsPage() {
  if (!maySettings((await getCrmContext()).access, "signIn")) return <NoAccess />;
  return <CompanySettings />;
}
