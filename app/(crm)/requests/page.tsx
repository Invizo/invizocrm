import type { Metadata } from "next";
import { RecordListPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Requests" };

export default function RequestsPage() {
  return <RecordListPage slug="requests" />;
}
