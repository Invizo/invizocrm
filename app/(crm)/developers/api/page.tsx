import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { ApiPage } from "@/components/developers/api-page";
import { getCrmContext } from "@/lib/access/context";
import { API_VERSION } from "@/lib/api/choices";
import { developerPages } from "@/lib/developers/pages";
import { settings } from "@/lib/settings/env";

export const metadata: Metadata = { title: "API" };

/** For admins: keys, webhooks with their deliveries, and the way to the documentation. */
export default async function DevelopersApiPage() {
  const context = await getCrmContext();
  if (!(await developerPages(context)).includes("api")) return <NoAccess />;
  return <ApiPage address={`${settings().APP_URL.replace(/\/$/, "")}/api/${API_VERSION}`} />;
}
