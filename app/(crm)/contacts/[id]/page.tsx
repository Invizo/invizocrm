import type { Metadata } from "next";
import { RecordDetailPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Contacts" };

export default async function ContactsRecordPage({ params }: { params: Promise<{ id: string }> }) {
  return <RecordDetailPage slug="contacts" id={(await params).id} />;
}
