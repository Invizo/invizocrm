"use client";

import { PageHeader } from "@/components/invizo/ui/page-header";
import { LinkTabs } from "@/components/invizo/ui/tabs";
import { useT } from "@/lib/i18n/client";

export function SignInHead({ current }: { current: "/settings/sign-in" | "/settings/sign-in/company" }) {
  const t = useT("settings");
  return (
    <>
      <PageHeader title={t("signInTitle")} subtitle={t("signInBody")} />
      <LinkTabs
        label={t("signInTitle")}
        current={current}
        tabs={[
          { href: "/settings/sign-in", label: t("rulesTitle") },
          { href: "/settings/sign-in/company", label: t("companyTitle") },
        ]}
      />
    </>
  );
}
