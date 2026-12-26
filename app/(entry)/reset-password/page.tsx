import type { Metadata } from "next";
import Link from "next/link";
import { Entry } from "@/components/auth/entry";
import { ResetForm } from "@/components/auth/simple-forms";
import { passwordHint } from "@/lib/auth/password-hint";
import { rulesForUser } from "@/lib/auth/rules";
import { systemDb } from "@/lib/db";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };

export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const { token } = await searchParams;
  const t = await getT("auth");
  const link =
    typeof token === "string"
      ? await systemDb().verification.findFirst({
          where: { identifier: `reset-password:${token}`, expiresAt: { gt: new Date() } },
        })
      : null;
  if (!link) {
    return (
      <Entry title={t("linkGoneTitle")} intro={t("linkGoneBody")}>
        <Link href="/forgot-password" className="shell-btn" data-variant="primary">
          {t("linkGoneReset")}
        </Link>
      </Entry>
    );
  }
  return (
    <Entry title={t("resetTitle")}>
      <ResetForm token={token as string} hint={await passwordHint(await rulesForUser(link.value))} />
    </Entry>
  );
}
