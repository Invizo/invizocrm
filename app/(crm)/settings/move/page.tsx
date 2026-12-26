import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { MoveIn } from "@/components/settings/move-in";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Move in" };

export default async function MovePage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return <MoveIn />;
}
