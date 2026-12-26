import { HelpAdminList } from "@/components/invizo/support/help-admin-list";
import { loadHelpList } from "@/lib/support/help-admin-data";
import { openSection } from "@/lib/support/manage";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("helpMetaTitle") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { website, tenant } = await openSection((await params).id, "help");
  return <HelpAdminList key={website.id} {...await loadHelpList(tenant)} />;
}
