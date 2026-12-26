import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArticleLinks, HelpSearch, HelpShell } from "@/components/invizo/support/help-shell";
import styles from "@/components/invizo/support/help.module.css";
import { rich } from "@/lib/i18n/rich";
import { getT } from "@/lib/i18n/server";
import { keptIn, keptLanguage, pageLanguage, type Query } from "@/lib/i18n/visitor-page";
import { listCollections, listLooseArticles, searchArticles } from "@/lib/support/help";
import { loadHelpSite, loadHelpSiteOrRedirect } from "@/lib/support/help-site";

type Props = {
  params: Promise<{ workspaceSlug: string; websiteSlug: string }>;
  searchParams: Promise<Query>;
};

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { workspaceSlug, websiteSlug } = await params;
  const site = await loadHelpSite(workspaceSlug, websiteSlug);
  const t = await getT("help", site ? await pageLanguage(site.languages, await searchParams) : "en");
  return { title: site ? t("titleOf", { name: site.websiteName }) : t("title") };
}

export default async function HelpHome({ params, searchParams }: Props) {
  const { workspaceSlug, websiteSlug } = await params;
  const asked = await searchParams;
  const raw = asked.q;
  const query = (Array.isArray(raw) ? raw[0] : raw)?.trim().slice(0, 200) ?? "";
  const kept = keptIn(asked);
  const search = query ? `${kept ? `${kept}&` : "?"}q=${encodeURIComponent(query)}` : kept;
  const site = await loadHelpSiteOrRedirect(workspaceSlug, websiteSlug, search);
  if (!site) notFound();
  const language = await keptLanguage(site.languages, asked);
  const t = await getT("help", language.lang);

  if (query) {
    const hits = await searchArticles(site.tenant, query);
    return (
      <HelpShell site={site} language={language} query={{ q: query }}>
        <div className={styles.hero}>
          <HelpSearch site={site} language={language} defaultValue={query} />
        </div>
        <h1 className={styles.resultsHead}>
          {hits.length ? t("results", { count: hits.length, query }) : t("noResults", { query })}
        </h1>
        {hits.map((hit) => (
          <div className={styles.hit} key={hit.id}>
            <Link className={styles.link} href={`${site.base}/articles/${hit.slug}${language.kept}`}>
              <bdi>{hit.title}</bdi>
            </Link>
            <p dir="auto">{hit.snippet}</p>
          </div>
        ))}
        {hits.length ? null : (
          <p className={styles.empty}>
            {rich(t("noResultsHint"), { home: (words) => <Link href={site.base + language.kept}>{words}</Link> })}
          </p>
        )}
      </HelpShell>
    );
  }

  const [all, loose] = await Promise.all([listCollections(site.tenant, { publishedOnly: true }), listLooseArticles(site.tenant)]);
  const collections = all.filter((collection) => collection.articles.length > 0);
  return (
    <HelpShell site={site} language={language}>
      <div className={styles.hero}>
        <h1>{t("heading")}</h1>
        <HelpSearch site={site} language={language} />
      </div>
      {collections.length === 0 && loose.length === 0 ? <p className={styles.empty}>{t("empty")}</p> : null}
      {collections.map((collection) => (
        <section className={styles.collection} key={collection.id}>
          <h2>
            <Link href={`${site.base}/collections/${collection.slug}${language.kept}`}>
              <bdi>{collection.title}</bdi>
            </Link>
          </h2>
          <ArticleLinks site={site} language={language} articles={collection.articles} />
        </section>
      ))}
      {loose.length ? (
        <section className={styles.collection}>
          <h2>{t(collections.length ? "moreArticles" : "articles")}</h2>
          <ArticleLinks site={site} language={language} articles={loose} />
        </section>
      ) : null}
    </HelpShell>
  );
}
