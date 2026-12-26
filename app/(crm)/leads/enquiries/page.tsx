import type { Metadata } from "next";
import { Enquiries } from "@/components/crm/enquiries";
import { NoAccess } from "@/components/crm/page-state";
import { getCrmContext } from "@/lib/access/context";
import { mayReview } from "@/lib/intake/review";

export const metadata: Metadata = { title: "Enquiries to look at" };

export default async function EnquiriesPage() {
  const context = await getCrmContext();
  if (!mayReview(context.access)) return <NoAccess />;
  return <Enquiries />;
}
