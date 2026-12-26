import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NoAccess, NotFoundState } from "@/components/crm/page-state";
import { PartsExample } from "@/components/crm/parts-example";
import { isProduction } from "@/lib/settings/env";

export const metadata: Metadata = { title: "Shared parts" };

/** Every shared part and page state in one place, for development only. */
export default function PartsPage() {
  if (isProduction) notFound();
  return <PartsExample refused={<NoAccess />} missing={<NotFoundState />} />;
}
