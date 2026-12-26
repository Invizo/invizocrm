import type { Metadata } from "next";
import { RecordDetailPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Leads" };

export default async function LeadsRecordPage({ params }: { params: Promise<{ id: string }> }) {
  return <RecordDetailPage slug="leads" id={(await params).id} />;
}
