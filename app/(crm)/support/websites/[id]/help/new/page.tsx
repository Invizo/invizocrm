import { HelpEditor } from "@/components/invizo/support/help-editor";
import { loadHelpEditor } from "@/lib/support/help-admin-data";
import { openSection } from "@/lib/support/manage";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("helpMetaNew") };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ title?: string }>;
}) {
  const { tenant } = await openSection((await params).id, "help");
  const { title } = await searchParams;
  return <HelpEditor {...await loadHelpEditor(tenant, null, (title ?? "").slice(0, 160))} />;
}
