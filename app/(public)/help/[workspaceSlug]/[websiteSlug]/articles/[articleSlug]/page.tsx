import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArticleFeedback } from "@/components/invizo/support/article-feedback";
import { HelpShell } from "@/components/invizo/support/help-shell";
import styles from "@/components/invizo/support/help.module.css";
import { formatDate } from "@/lib/i18n/format";
import { getT } from "@/lib/i18n/server";
import { keptIn, keptLanguage, type Query } from "@/lib/i18n/visitor-page";
import { HelpNotFoundError, getPublishedArticle } from "@/lib/support/help";
import { loadHelpSite, loadHelpSiteOrRedirect } from "@/lib/support/help-site";
import { plainText } from "@/lib/support/markdown";

type Props = {
  params: Promise<{ workspaceSlug: string; websiteSlug: string; articleSlug: string }>;
  searchParams: Promise<Query>;
};

async function load({ params, searchParams }: Props, follow = false) {
  const { workspaceSlug, websiteSlug, articleSlug } = await params;
  const site = follow
    ? await loadHelpSiteOrRedirect(
        workspaceSlug,
        websiteSlug,
        `/articles/${encodeURIComponent(articleSlug)}${keptIn(await searchParams)}`,
      )
    : await loadHelpSite(workspaceSlug, websiteSlug);
  if (!site) return null;
  const language = await keptLanguage(site.languages, await searchParams);
  try {
    return { site, language, article: await getPublishedArticle(site.tenant, articleSlug) };
  } catch (error) {
    if (error instanceof HelpNotFoundError) return null;
    throw error;
  }
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const found = await load(props);
  const t = await getT("help", found?.language.lang ?? "en");
  if (!found) return { title: t("title") };
  return { title: `${found.article.title}, ${found.site.websiteName}`, description: plainText(found.article.body) };
}

export default async function ArticlePage(props: Props) {
  const found = await load(props, true);
  if (!found) notFound();
  const { site, language, article } = found;
  const t = await getT("help", language.lang);
  return (
    <HelpShell site={site} language={language} path={`/articles/${article.slug}`}>
      <article className={styles.article}>
        <p className={styles.crumbs}>
          <Link href={site.base + language.kept}>{t("allArticles")}</Link>
          {article.collection ? (
            <>
              {" / "}
              <Link href={`${site.base}/collections/${article.collection.slug}${language.kept}`}>{article.collection.title}</Link>
            </>
          ) : null}
        </p>
        <h1 dir="auto">{article.title}</h1>
        <p className={styles.muted}>
          {t("updated", { date: formatDate(language.lang, article.updatedAt, { dateStyle: "long" }) })}
        </p>
        {/* Rendered from escaped markdown; see lib/support/markdown.ts. */}
        <div className={styles.prose} dir="auto" dangerouslySetInnerHTML={{ __html: article.html }} />
        <ArticleFeedback
          workspaceSlug={site.workspaceSlug}
          websiteSlug={site.websiteSlug}
          websiteName={site.websiteName}
          articleId={article.id}
        />
      </article>
    </HelpShell>
  );
}
