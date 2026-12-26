import type { Metadata } from "next";
import { Entry } from "@/components/auth/entry";
import { SetupForm } from "@/components/auth/setup-form";
import { readSetupLink } from "@/lib/auth/join";
import { getT } from "@/lib/i18n/server";
import { countryChoices, currencyChoices, timeZoneChoices } from "@/lib/regions";

export const metadata: Metadata = { title: "Set up your agency", referrer: "no-referrer" };

export default async function SetupPage({ searchParams }: PageProps<"/setup">) {
  const { token } = await searchParams;
  const t = await getT("auth");
  const link = typeof token === "string" ? await readSetupLink(token) : null;
  if (!link) return <Entry title={t("linkGoneTitle")} intro={`${t("linkGoneBody")} ${t("linkGoneSetup")}`} />;
  return (
    <Entry title={t("setupTitle")} intro={t("setupBody")} wide>
      <SetupForm
        token={token as string}
        fixedEmail={link.email}
        choices={{ countries: countryChoices(), currencies: currencyChoices(), timeZones: timeZoneChoices() }}
      />
    </Entry>
  );
}
