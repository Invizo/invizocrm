import type { Metadata } from "next";
import { RecordDetailPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Companies" };

export default async function CompaniesRecordPage({ params }: { params: Promise<{ id: string }> }) {
  return <RecordDetailPage slug="companies" id={(await params).id} />;
}
