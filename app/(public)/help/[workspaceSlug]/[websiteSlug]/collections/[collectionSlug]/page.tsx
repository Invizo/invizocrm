import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArticleLinks, HelpShell } from "@/components/invizo/support/help-shell";
import styles from "@/components/invizo/support/help.module.css";
import { getT } from "@/lib/i18n/server";
import { keptIn, keptLanguage, type Query } from "@/lib/i18n/visitor-page";
import { listCollections } from "@/lib/support/help";
import { loadHelpSite, loadHelpSiteOrRedirect } from "@/lib/support/help-site";

type Props = {
  params: Promise<{ workspaceSlug: string; websiteSlug: string; collectionSlug: string }>;
  searchParams: Promise<Query>;
};

async function load({ params, searchParams }: Props, follow = false) {
  const { workspaceSlug, websiteSlug, collectionSlug } = await params;
  const site = follow
    ? await loadHelpSiteOrRedirect(
        workspaceSlug,
        websiteSlug,
        `/collections/${encodeURIComponent(collectionSlug)}${keptIn(await searchParams)}`,
      )
    : await loadHelpSite(workspaceSlug, websiteSlug);
  if (!site) return null;
  const language = await keptLanguage(site.languages, await searchParams);
  const all = await listCollections(site.tenant, { publishedOnly: true });
  const collection = all.find(({ slug, articles }) => slug === collectionSlug && articles.length > 0);
  return collection ? { site, language, collection } : null;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const found = await load(props);
  const t = await getT("help", found?.language.lang ?? "en");
  return { title: found ? `${found.collection.title}, ${t("titleOf", { name: found.site.websiteName })}` : t("title") };
}

export default async function CollectionPage(props: Props) {
  const found = await load(props, true);
  if (!found) notFound();
  const { site, language, collection } = found;
  const t = await getT("help", language.lang);
  return (
    <HelpShell site={site} language={language} path={`/collections/${collection.slug}`}>
      <article className={styles.article}>
        <p className={styles.crumbs}>
          <Link href={site.base + language.kept}>{t("allArticles")}</Link>
        </p>
        <h1 dir="auto">{collection.title}</h1>
        <ArticleLinks site={site} language={language} articles={collection.articles} />
      </article>
    </HelpShell>
  );
}
