import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { EnquirySettings } from "@/components/settings/enquiry-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Enquiries from portals" };

export default async function EnquirySettingsPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return <EnquirySettings />;
}
