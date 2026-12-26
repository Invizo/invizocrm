"use client";

import Link from "next/link";
import { useT } from "@/lib/i18n/client";

/** What support shows before the workspace has any website. `framed` adds the page padding the inbox lacks. */
export function SupportFirstWebsite({
  canAdd,
  framed = false,
  headingLevel = 2,
}: {
  canAdd: boolean;
  framed?: boolean;
  headingLevel?: 1 | 2;
}) {
  const t = useT("supportAdmin");
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <section className="support-first" data-framed={framed || undefined} aria-labelledby="support-first-title">
      <Heading id="support-first-title">{t("propFirstTitle")}</Heading>
      <p>{t("propFirstText")}</p>
      {canAdd ? (
        <Link href="/support/websites?add=1" className="shell-btn" data-variant="primary">
          {t("propAdd")}
        </Link>
      ) : (
        <p className="muted">{t("propFirstReadonly")}</p>
      )}
    </section>
  );
}
