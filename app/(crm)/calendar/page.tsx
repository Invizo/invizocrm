import type { Metadata } from "next";
import { CalendarPage } from "@/components/crm/calendar/calendar-page";
import { NoAccess } from "@/components/crm/page-state";
import { getCrmContext } from "@/lib/access/context";
import { levelOf, permission } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Calendar" };

export default async function CalendarRoute() {
  const { access } = await getCrmContext();
  if (levelOf(access, "event", "read") === "no" && permission(access, "calendar") === "no") return <NoAccess />;
  return <CalendarPage />;
}
