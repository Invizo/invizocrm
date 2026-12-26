import type { Metadata } from "next";
import { RecordListPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Properties" };

export default function PropertiesPage() {
  return <RecordListPage slug="properties" />;
}
