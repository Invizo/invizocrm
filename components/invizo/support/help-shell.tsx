import Link from "next/link";
import type { ReactNode } from "react";
import { VisitorFrame } from "@/components/public/visitor-frame";
import { rich } from "@/lib/i18n/rich";
import type { Locale } from "@/lib/i18n/locales";
import { getT } from "@/lib/i18n/server";
import type { HelpSite } from "@/lib/support/help-site";
import styles from "./help.module.css";

/** The page's language, and what its links carry on once the visitor chose it themselves. */
export type HelpLanguage = { lang: Locale; kept: string };

/** `path` is this page after the address of the help center. */
export async function HelpShell({
  site,
  language: { lang, kept },
  path = "",
  query,
  children,
}: {
  site: HelpSite;
  language: HelpLanguage;
  path?: string;
  query?: Record<string, string>;
  children: ReactNode;
}) {
  const t = await getT("help", lang);
  return (
    <VisitorFrame lang={lang} languages={site.languages} path={site.base + path} query={query} messages={["common", "help"]}>
      <div className={styles.page}>
        <header className={styles.top}>
          <Link href={site.base + kept} className={styles.brand}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the logo comes from this workspace's own storage */}
            {site.logo ? <img className={styles.logo} src={site.logo} alt="" width={28} height={28} /> : null}
            {t("titleOf", { name: site.websiteName })}
          </Link>
        </header>
        <main className={styles.wrap}>
          {children}
          <p className={styles.contact}>
            {site.url
              ? rich(t("stillStuck", { name: site.websiteName }), { site: (words) => <a href={site.url!}>{words}</a> })
              : t("stillStuckPlain", { name: site.websiteName })}
          </p>
        </main>
      </div>
    </VisitorFrame>
  );
}

export async function HelpSearch({
  site,
  language: { lang, kept },
  defaultValue = "",
}: {
  site: HelpSite;
  language: HelpLanguage;
  defaultValue?: string;
}) {
  const t = await getT("help", lang);
  return (
    <form className={styles.search} action={site.base} role="search">
      {kept ? <input type="hidden" name="lang" value={lang} /> : null}
      <input
        type="search"
        name="q"
        defaultValue={defaultValue}
        placeholder={t("searchPlaceholder")}
        aria-label={t("searchLabel")}
        maxLength={200}
      />
      <button type="submit">{t("search")}</button>
    </form>
  );
}

export function ArticleLinks({
  site,
  language,
  articles,
}: {
  site: HelpSite;
  language: HelpLanguage;
  articles: { id: string; title: string; slug: string }[];
}) {
  return (
    <ul className={styles.list}>
      {articles.map((article) => (
        <li key={article.id}>
          <Link className={styles.link} href={`${site.base}/articles/${article.slug}${language.kept}`}>
            <bdi>{article.title}</bdi>
          </Link>
        </li>
      ))}
    </ul>
  );
}
