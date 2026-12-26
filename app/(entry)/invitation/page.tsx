import type { Metadata } from "next";
import { Entry } from "@/components/auth/entry";
import { InvitationForm } from "@/components/auth/simple-forms";
import { readInvitation } from "@/lib/auth/join";
import { passwordHint } from "@/lib/auth/password-hint";
import { rulesOf } from "@/lib/auth/rules";
import { workspaceDb } from "@/lib/db";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Invitation", referrer: "no-referrer" };

export default async function InvitationPage({ searchParams }: PageProps<"/invitation">) {
  const { token } = await searchParams;
  const t = await getT("auth");
  const invitation = typeof token === "string" ? await readInvitation(token) : null;
  if (!invitation) return <Entry title={t("linkGoneTitle")} intro={`${t("linkGoneBody")} ${t("linkGoneInvite")}`} />;
  const rules = rulesOf(await workspaceDb(invitation.workspaceId).signInRules.findFirst());
  return (
    <Entry
      title={t("inviteTitle", { workspace: invitation.workspaceName })}
      intro={invitation.invitedBy ? t("inviteBy", { name: invitation.invitedBy }) : undefined}
    >
      <InvitationForm
        token={token as string}
        email={invitation.email}
        hasAccount={invitation.hasAccount}
        hint={await passwordHint(rules)}
      />
    </Entry>
  );
}
