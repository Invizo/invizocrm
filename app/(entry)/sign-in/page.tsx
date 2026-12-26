import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Entry } from "@/components/auth/entry";
import { SignInForm } from "@/components/auth/sign-in-form";
import { companyChoices } from "@/lib/auth/company/config";
import { readContext } from "@/lib/access/context";
import { signedQuery, startAgain } from "@/lib/apps/request";
import { nextPath } from "@/lib/auth/next-path";
import { getT } from "@/lib/i18n/server";
import { settings } from "@/lib/settings/env";

export const metadata: Metadata = { title: "Sign in" };

/** What the way back from a company's sign-in can report. */
const PROBLEMS = ["company_refused", "company_again", "company_cancelled", "provider_failed"] as const;
type Problem = (typeof PROBLEMS)[number];

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const search = await searchParams;
  const { reset, agency, problem } = search;
  // An AI app sent this person, and they must sign in before they are asked to agree.
  const fromApp = signedQuery(search);
  const next = fromApp ? startAgain(fromApp) : nextPath(search.next);
  if ((await readContext()).state !== "signed_out") redirect(next);
  const t = await getT("auth");
  return (
    <Entry title={t("signInTitle")}>
      {reset === "done" ? (
        <div className="ui-notice" data-tone="success" role="status">
          {t("passwordReset")}
        </div>
      ) : null}
      <SignInForm
        next={next}
        canSignUp={settings().PUBLIC_SIGN_UP}
        companies={await companyChoices(typeof agency === "string" ? agency : undefined)}
        problem={PROBLEMS.includes(problem as Problem) ? t(`problem_${problem as Problem}`) : null}
      />
    </Entry>
  );
}
