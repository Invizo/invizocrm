import type { Metadata } from "next";
import { RecordListPage } from "@/components/crm/records/pages";

export const metadata: Metadata = { title: "Contacts" };

export default function ContactsPage() {
  return <RecordListPage slug="contacts" />;
}
