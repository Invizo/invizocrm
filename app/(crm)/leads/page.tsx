import type { Metadata } from "next";
import { RecordListPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Leads" };

export default function LeadsPage() {
  return <RecordListPage slug="leads" />;
}
