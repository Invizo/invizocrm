import type { Metadata } from "next";
import { OffersPage } from "@/components/crm/deals/offers-page";
import { NoAccess } from "@/components/crm/page-state";
import { getCrmContext } from "@/lib/access/context";
import { levelOf } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Offers" };

export default async function OffersRoute() {
  const { access } = await getCrmContext();
  if (levelOf(access, "offer", "read") === "no") return <NoAccess />;
  return <OffersPage />;
}
