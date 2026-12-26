import type { Metadata } from "next";
import Link from "next/link";
import { Entry } from "@/components/auth/entry";
import { LinkForm } from "@/components/auth/simple-forms";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Reset your password" };

export default async function ForgotPasswordPage() {
  const t = await getT("auth");
  return (
    <Entry title={t("forgotTitle")} intro={t("forgotBody")}>
      <LinkForm kind="reset" />
      <p style={{ marginBottom: 0 }}>
        <Link className="link" href="/sign-in">
          {t("toSignIn")}
        </Link>
      </p>
    </Entry>
  );
}
