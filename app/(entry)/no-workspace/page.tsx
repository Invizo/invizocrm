import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Entry } from "@/components/auth/entry";
import { OtherWorkspaces } from "@/components/auth/other-workspaces";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { ENTRY_PAGES, readContext, readSession } from "@/lib/access/context";
import { systemDb } from "@/lib/db";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "No workspace" };

/** Why a signed-in person sees no workspace, and what they can do about it. */
export default async function NoWorkspacePage() {
  const result = await readContext();
  if (result.state === "ok") redirect("/today");
  if (result.state === "signed_out" || result.state === "needs_two_step") redirect(ENTRY_PAGES[result.state]);
  const t = await getT("auth");
  if (result.state === "no_workspace")
    return (
      <Entry title={t("noWorkspaceTitle")} intro={t("noWorkspaceBody")}>
        <SignOutButton label={t("startOver")} />
      </Entry>
    );
  const session = (await readSession())!;
  const others = session.onlyWorkspaceId
    ? []
    : await systemDb().workspace.findMany({
        where: { id: { not: result.workspaceId }, memberships: { some: { userId: session.userId, deactivatedAt: null } } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
  const { workspaceName: workspace } = result;
  if (result.state === "address_refused")
    return (
      <Entry
        title={t("addressTitle", { workspace })}
        intro={result.address ? t("addressBody", { address: result.address }) : t("addressBodyUnknown")}
      >
        <SignOutButton label={t("startOver")} />
        <OtherWorkspaces workspaces={others} />
      </Entry>
    );
  return (
    <Entry title={t("companyOnlyTitle")} intro={t("companyOnlyBody", { workspace })}>
      <SignOutButton label={t("toSignIn")} to={`/sign-in?agency=${encodeURIComponent(result.workspaceSlug)}`} />
      <OtherWorkspaces workspaces={others} />
    </Entry>
  );
}
