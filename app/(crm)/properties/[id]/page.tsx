import type { Metadata } from "next";
import { RecordDetailPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Properties" };

export default async function PropertiesRecordPage({ params }: { params: Promise<{ id: string }> }) {
  return <RecordDetailPage slug="properties" id={(await params).id} />;
}
