import { notFound, redirect } from "next/navigation";
import { HelpEditor } from "@/components/invizo/support/help-editor";
import { HelpNotFoundError } from "@/lib/support/help";
import { loadHelpEditor } from "@/lib/support/help-admin-data";
import { openSection } from "@/lib/support/manage";
import { websitePath } from "@/lib/support/permissions";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("helpMetaEdit") };
}

export default async function Page({ params }: { params: Promise<{ id: string; articleId: string }> }) {
  const { id, articleId } = await params;
  const { context, workspaceId, website, tenant } = await openSection(id, "help");
  const article = await context.db.helpArticle.findFirst({ where: { id: articleId, workspaceId }, select: { websiteId: true } });
  if (!article) notFound();
  // An article is edited under its own website; a link with another website's id is sent there.
  if (article.websiteId !== website.id) redirect(`${websitePath(article.websiteId, "help")}/${articleId}`);
  const data = await loadHelpEditor(tenant, articleId).catch((error) => {
    if (error instanceof HelpNotFoundError) notFound();
    throw error;
  });
  return <HelpEditor {...data} />;
}
