import type { Metadata } from "next";
import { AccountSettings } from "@/components/settings/account-settings";
import { getCrmContext } from "@/lib/access/context";
import { passwordHint } from "@/lib/auth/password-hint";
import { rulesForUser, rulesOf } from "@/lib/auth/rules";
import { systemDb } from "@/lib/db";

export const metadata: Metadata = { title: "My account" };

export default async function AccountSettingsPage() {
  const { user, db, accountLocked } = await getCrmContext();
  const [apps, passwords, rules, mine] = await Promise.all([
    systemDb().twoFactor.count({ where: { userId: user.id, verified: true } }),
    systemDb().account.count({ where: { userId: user.id, providerId: "credential" } }),
    db.signInRules.findFirst(),
    rulesForUser(user.id),
  ]);
  return (
    <AccountSettings
      name={user.name}
      email={user.email}
      twoStep={!user.twoFactorEnabled ? "off" : apps > 0 ? "app" : "email"}
      required={rulesOf(rules).requireTwoStep}
      ways={{ app: mine.twoStepByApp, email: mine.twoStepByEmail }}
      hint={await passwordHint(mine)}
      hasPassword={passwords > 0}
      locked={accountLocked}
    />
  );
}
