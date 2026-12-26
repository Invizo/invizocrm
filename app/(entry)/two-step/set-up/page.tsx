import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Entry } from "@/components/auth/entry";
import { RequiredTwoStep } from "@/components/auth/required-two-step";
import { readContext } from "@/lib/access/context";
import { rulesForUser } from "@/lib/auth/rules";
import { systemDb } from "@/lib/db";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Two-step sign-in" };

export default async function RequiredTwoStepPage() {
  const result = await readContext();
  if (result.state === "signed_out") redirect("/sign-in");
  if (result.state !== "needs_two_step") redirect("/today");
  const [{ email }, rules, passwords] = await Promise.all([
    systemDb().user.findUniqueOrThrow({ where: { id: result.userId } }),
    rulesForUser(result.userId),
    systemDb().account.count({ where: { userId: result.userId, providerId: "credential" } }),
  ]);
  const t = await getT("auth");
  return (
    <Entry title={t("twoStepTitle")} intro={t("twoStepRequired")}>
      <RequiredTwoStep
        email={email}
        ways={{ app: rules.twoStepByApp, email: rules.twoStepByEmail }}
        hasPassword={passwords > 0}
      />
    </Entry>
  );
}
