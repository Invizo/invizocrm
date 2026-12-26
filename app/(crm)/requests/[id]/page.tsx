import type { Metadata } from "next";
import { RecordDetailPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Requests" };

export default async function RequestsRecordPage({ params }: { params: Promise<{ id: string }> }) {
  return <RecordDetailPage slug="requests" id={(await params).id} />;
}
