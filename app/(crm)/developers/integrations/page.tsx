import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { Integrations } from "@/components/developers/integrations";
import { getCrmContext } from "@/lib/access/context";
import { developerPages } from "@/lib/developers/pages";

export const metadata: Metadata = { title: "Integrations" };

/** For admins: every outside service, what goes there, its state and the way to its one setup page. */
export default async function IntegrationsPage() {
  const context = await getCrmContext();
  if (!(await developerPages(context)).includes("integrations")) return <NoAccess />;
  return <Integrations />;
}
