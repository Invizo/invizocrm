import type { Metadata } from "next";
import { Card } from "@/components/invizo/ui/card";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { getCrmContext } from "@/lib/access/context";
import { getT } from "@/lib/i18n/server";
import { APP_VERSION, sourceAddress } from "@/lib/version";

export const metadata: Metadata = { title: "About" };

export default async function AboutPage() {
  await getCrmContext();
  const t = await getT("operations");
  const source = sourceAddress();
  return (
    <>
      <PageHeader title={t("aboutTitle")} />
      <Card>
        <div className="ui-card-body ui-form">
          <p>{t("aboutVersion", { version: APP_VERSION })}</p>
          <p className="muted">{t("aboutLicence")}</p>
          {source ? (
            <p>
              <a className="link" href={source} target="_blank" rel="noreferrer">
                {t("aboutSource")}
              </a>
            </p>
          ) : (
            <p className="ui-hint">{t("aboutNoSource")}</p>
          )}
        </div>
      </Card>
    </>
  );
}
