import type { PasswordRules } from "@/lib/auth/password";
import { getT } from "@/lib/i18n/server";

/** The rules a new password must meet, as one sentence for under the field. */
export async function passwordHint(rules: PasswordRules): Promise<string> {
  const t = await getT("auth");
  const extra = [
    rules.passwordLetters > 0 && t("hintLetters", { count: rules.passwordLetters }),
    rules.passwordDigits > 0 && t("hintDigits", { count: rules.passwordDigits }),
    rules.passwordBothCases && t("hintBothCases"),
  ].filter(Boolean);
  const length = t("hintLength", { count: rules.passwordLength });
  return extra.length ? `${[length, ...extra].join(", ")}.` : `${length}. ${t("hintWords")}`;
}
