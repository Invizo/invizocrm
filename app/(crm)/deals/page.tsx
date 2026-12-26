import type { Metadata } from "next";
import { RecordListPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Deals" };

export default function DealsPage() {
  return <RecordListPage slug="deals" />;
}
