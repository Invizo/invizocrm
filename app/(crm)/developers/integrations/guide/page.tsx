import type { Metadata } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/crm/page-state";
import { Card } from "@/components/invizo/ui/card";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { getCrmContext } from "@/lib/access/context";
import { developerPages } from "@/lib/developers/pages";
import { getT } from "@/lib/i18n/server";
import { SERVICES } from "@/lib/integrations/services";

export const metadata: Metadata = { title: "Setting up outside services" };

/** How each service is set up, read from the same list as the Integrations page. */
export default async function IntegrationsGuidePage() {
  const context = await getCrmContext();
  if (!(await developerPages(context)).includes("integrations")) return <NoAccess />;
  const t = await getT("developers");
  return (
    <>
      <PageHeader title={t("guideTitle")} subtitle={t("guideBody")} />
      <Card>
        <dl className="dev-guide">
          {SERVICES.map((service) => (
            <div key={service.id} id={service.id}>
              <dt>{t(`svc_${service.id}_name`)}</dt>
              <dd>
                <span className="muted">{t(service.operator ? "guideWho_operator" : "guideWho_workspace")}</span>
                {t(`svc_${service.id}_guide`)}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      <p>
        <Link href="/developers/integrations" className="link">
          {t("guideBack")}
        </Link>
      </p>
    </>
  );
}
