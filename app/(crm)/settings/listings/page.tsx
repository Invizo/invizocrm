import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { ListingSource } from "@/components/settings/listing-source";
import { ListingSources } from "@/components/settings/listing-sources";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Listing feeds" };

export default async function ListingSourcesPage({ searchParams }: { searchParams: Promise<{ source?: string | string[] }> }) {
  const [context, { source }] = await Promise.all([getCrmContext(), searchParams]);
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return typeof source === "string" && source ? <ListingSource key={source} id={source} /> : <ListingSources />;
}
