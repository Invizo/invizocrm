import type { Metadata } from "next";
import { CalendarSettings } from "@/components/settings/calendar-settings";
import { getCrmContext } from "@/lib/access/context";

export const metadata: Metadata = { title: "Calendars" };

export default async function CalendarsPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  await getCrmContext();
  return <CalendarSettings result={(await searchParams).result} />;
}
