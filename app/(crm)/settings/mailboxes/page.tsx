import type { Metadata } from "next";
import { MailboxSettings } from "@/components/settings/mailbox-settings";
import { getCrmContext } from "@/lib/access/context";

export const metadata: Metadata = { title: "Mailboxes" };

export default async function MailboxesPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  await getCrmContext();
  return <MailboxSettings result={(await searchParams).result} />;
}
