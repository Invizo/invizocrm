import type { Metadata } from "next";
import { RecordDetailPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Deals" };

export default async function DealsRecordPage({ params }: { params: Promise<{ id: string }> }) {
  return <RecordDetailPage slug="deals" id={(await params).id} />;
}
