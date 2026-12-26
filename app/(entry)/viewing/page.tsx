import type { Metadata } from "next";
import { Entry } from "@/components/auth/entry";
import { ViewingCard } from "@/components/crm/calendar/viewing";
import { VisitorFrame } from "@/components/public/visitor-frame";
import { ApiError } from "@/lib/http/errors";
import { VISITOR_LANGUAGES } from "@/lib/i18n/locales";
import { getT } from "@/lib/i18n/server";
import { pageLanguage } from "@/lib/i18n/visitor-page";
import { readChoice, type ViewingChoice } from "@/lib/intake/answer";

export const metadata: Metadata = { title: "Choose a viewing time", referrer: "no-referrer", robots: { index: false } };

export default async function ViewingPage({ searchParams }: PageProps<"/viewing">) {
  const query = await searchParams;
  const { token } = query;
  let choice: ViewingChoice | null = null;
  try {
    if (typeof token === "string") choice = await readChoice(token);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
  }
  // Nobody knows whose link a wrong one was, so that page can only follow the browser.
  const languages = choice?.languages ?? [...VISITOR_LANGUAGES];
  const lang = await pageLanguage(languages, query, choice?.language);
  const t = await getT("intake", lang);
  const frame = { lang, path: "/viewing", messages: ["common", "calendar", "intake", "visitor"] as const };
  if (!choice)
    return (
      <VisitorFrame {...frame} languages={[lang]}>
        <Entry title={t("viewingGoneTitle")} intro={t("viewingGone")} />
      </VisitorFrame>
    );
  return (
    <VisitorFrame {...frame} languages={languages} query={{ token: token as string }}>
      <Entry title={t("viewingTitle")} agency={choice.agency} wide>
        <ViewingCard token={token as string} initial={choice} />
      </Entry>
    </VisitorFrame>
  );
}
