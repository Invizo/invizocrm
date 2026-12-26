import type { Metadata } from "next";
import { HoursSettings } from "@/components/settings/hours-settings";
import { getCrmContext } from "@/lib/access/context";
import { colleagues } from "@/lib/records/colleagues";
import { timeZoneChoices } from "@/lib/regions";

export const metadata: Metadata = { title: "Working hours" };

export default async function HoursPage() {
  const context = await getCrmContext();
  const { people } = await colleagues(context);
  const own = context.access.userId;
  return (
    <HoursSettings
      people={people.filter((person) => person.assignable || person.id === own).map(({ id, name }) => ({ id, name }))}
      zones={timeZoneChoices()}
    />
  );
}
