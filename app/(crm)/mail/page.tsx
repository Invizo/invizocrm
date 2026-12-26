import type { Metadata } from "next";
import { MailPage } from "@/components/crm/mail/mail-page";
import { getCrmContext } from "@/lib/access/context";

export const metadata: Metadata = { title: "Mail" };

export default async function MailRoute() {
  await getCrmContext();
  return <MailPage />;
}
