import type { Metadata } from "next";
import { Suspense } from "react";
import { Automation } from "@/components/crm/automation/automation";
import { NoAccess } from "@/components/crm/page-state";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Automation" };

export default async function AutomationPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "workspace")) return <NoAccess />;
  return (
    <Suspense>
      <Automation />
    </Suspense>
  );
}
