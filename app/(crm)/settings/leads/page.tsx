import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { LeadRulesSettings } from "@/components/settings/lead-rules-settings";
import { ValuersSettings } from "@/components/settings/valuers-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { readValuers } from "@/lib/calendar/valuers";
import { colleagues } from "@/lib/records/colleagues";
import { readLeadRules } from "@/lib/records/leads";

export const metadata: Metadata = { title: "Lead assignment" };

export default async function LeadRulesPage() {
  const context = await getCrmContext();
  if (!maySettings(context.access, "records")) return <NoAccess />;
  const [initial, valuers, { people }] = await Promise.all([readLeadRules(context), readValuers(context), colleagues(context)]);
  const names = people.map(({ id, name }) => ({ id, name }));
  return (
    <>
      <LeadRulesSettings initial={initial} people={names} />
      <ValuersSettings initial={valuers} people={names} />
    </>
  );
}
