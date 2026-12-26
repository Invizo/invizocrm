import { redirect } from "next/navigation";
import { NoAccess } from "@/components/crm/page-state";
import { getCrmContext } from "@/lib/access/context";
import { developerPages } from "@/lib/developers/pages";

/** The section itself has no page: it leads to the first of its pages the person may use. */
export default async function DevelopersPage() {
  const [first] = await developerPages(await getCrmContext());
  if (!first) return <NoAccess />;
  redirect(`/developers/${first}`);
}
