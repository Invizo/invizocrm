import type { Metadata } from "next";
import { RecordListPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Companies" };

export default function CompaniesPage() {
  return <RecordListPage slug="companies" />;
}
