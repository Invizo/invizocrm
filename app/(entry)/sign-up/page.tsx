import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Entry } from "@/components/auth/entry";
import { LinkForm } from "@/components/auth/simple-forms";
import { getT } from "@/lib/i18n/server";
import { settings } from "@/lib/settings/env";

export const metadata: Metadata = { title: "Create a workspace" };

export default async function SignUpPage() {
  if (!settings().PUBLIC_SIGN_UP) notFound();
  const t = await getT("auth");
  return (
    <Entry title={t("signUpTitle")} intro={t("signUpBody")}>
      <LinkForm kind="sign-up" />
    </Entry>
  );
}
