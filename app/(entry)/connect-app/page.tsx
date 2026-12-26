import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AgreeForm, BackToApp } from "@/components/apps/agree-form";
import { Entry } from "@/components/auth/entry";
import { ENTRY_PAGES, readContext } from "@/lib/access/context";
import { readAgreement } from "@/lib/apps/agree";
import { signedQuery } from "@/lib/apps/request";
import { I18nProvider } from "@/lib/i18n/client";
import { getMessages, getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Connect an app", referrer: "no-referrer", robots: { index: false } };

/**
 * Where an AI app sends a person to ask for a connection. The page says who asks, as whom the app would work and
 * what it could do, and nothing is connected before the person says yes here.
 */
export default async function ConnectAppPage({ searchParams }: PageProps<"/connect-app">) {
  const query = signedQuery(await searchParams);
  const t = await getT("apps");
  const refused = (state: "invalid" | "no_app", workspace = "") => (
    <Entry title={t(`${state}Title`)} intro={`${t(`${state}Body`, { workspace })} ${t("nothing")}`}>
      <div className="ui-actions">
        <Link href="/" className="shell-btn" data-size="lg">
          {t("openCrm")}
        </Link>
      </div>
    </Entry>
  );
  if (!query) return refused("invalid");
  const result = await readContext();
  if (result.state === "signed_out") redirect(`/sign-in?${query}`);
  if (result.state !== "ok") redirect(ENTRY_PAGES[result.state]);
  const { context } = result;
  const workspace = context.workspace.name;
  const view = await readAgreement(context, query);
  if (view.state === "invalid" || view.state === "no_app") return refused(view.state, workspace);
  const messages = await getMessages(["apps"]);
  if (view.state !== "ready")
    return (
      <Entry title={t(`${view.state}Title`, { workspace })} intro={`${t(`${view.state}Body`, { workspace })} ${t("nothing")}`}>
        <I18nProvider messages={messages}>
          <BackToApp query={query} />
        </I18nProvider>
      </Entry>
    );
  const { app } = view;
  return (
    <Entry wide title={t("agreeTitle", { app: app.name, workspace })} intro={t("agreeIntro", { app: app.name })}>
      {view.connected ? (
        <div className="ui-notice" role="status">
          {t("agreeAgain")}
        </div>
      ) : null}
      <dl className="crm-facts agree-facts">
        <dt>{t("factApp")}</dt>
        <dd>
          {app.name}
          <span className="ui-hint">
            {app.publishedAt ? t("factPublished", { address: app.publishedAt }) : t("factRegistered")}
          </span>
        </dd>
        <dt>{t("factReturn")}</dt>
        <dd>{app.returnsTo}</dd>
        <dt>{t("factYou")}</dt>
        <dd>
          {context.user.name}
          <span className="ui-hint">{context.user.email}</span>
        </dd>
        <dt>{t("factWorkspace")}</dt>
        <dd>{workspace}</dd>
      </dl>
      <div>
        <h2 className="entry-part">{t("canTitle")}</h2>
        <p className="agree-can">{t("canRead")}</p>
      </div>
      <I18nProvider messages={messages}>
        <AgreeForm query={query} app={app.name} asksChange={view.asksChange} changesNow={view.connected?.mayChange ?? false} />
      </I18nProvider>
    </Entry>
  );
}
