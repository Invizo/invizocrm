import { cache } from "react";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { readContext, type CrmContext } from "@/lib/access/context";
import { ApiError } from "@/lib/http/errors";
import { settings } from "@/lib/settings/env";
import {
  levelOfMember,
  openSupportPages,
  type BooleanPermission,
  type SupportLevel,
  type SupportPermissions,
} from "@/lib/support/permissions";
import { supportPermissionsFor } from "@/lib/support/role-settings";
import { requireTenant, type Tenant } from "@/lib/support/tenant";

export type SupportMember = { level: SupportLevel; isAdmin: boolean; permissions: SupportPermissions };

/** What the signed-in person may do in support, or null when they have no support level. Admins always have full access. */
export const supportMember = cache(async (context: CrmContext): Promise<SupportMember | null> => {
  const isAdmin = context.kind === "ADMIN";
  const row = await context.db.membership.findFirst({
    where: { workspaceId: context.workspaceId, userId: context.user.id, deactivatedAt: null },
    select: { kind: true, supportLevel: true },
  });
  const level = row ? levelOfMember({ ...row, kind: context.kind }) : null;
  if (!level) return null;
  return { level, isAdmin, permissions: await supportPermissionsFor(context.workspaceId, level, isAdmin) };
});

/** The signed-in person with their rights in support, for addresses that work with CRM records too. */
export async function supportAsker(context: CrmContext): Promise<{ context: CrmContext; permissions: SupportPermissions }> {
  const member = await supportMember(context);
  if (!member) throw new ApiError(403, "forbidden", "You need a support level to open conversations.");
  return { context, permissions: member.permissions };
}

/** The support pages in the sidebar and settings this person may open; none without a support level. */
export async function supportPagesFor(context: CrmContext): Promise<string[]> {
  const member = await supportMember(context);
  return member ? ["/support/inbox", "/support/websites", ...openSupportPages(member.permissions)] : [];
}

type Granted = SupportMember & { error: null; userId: string; displayName: string; workspaceId: string; context: CrmContext };
type None<T> = { [K in keyof T]: null };
type Refused = { error: NextResponse } & None<Omit<Granted, "error">>;

const refuse = (error: NextResponse): Refused => ({
  error,
  userId: null,
  displayName: null,
  workspaceId: null,
  context: null,
  level: null,
  isAdmin: null,
  permissions: null,
});

export function forbidden(message: string) {
  return NextResponse.json({ error: message }, { status: 403 });
}

export const REFUSALS: Record<BooleanPermission, string> = {
  handleAny: "This conversation belongs to another agent",
  assignOthers: "Your level cannot assign conversations to other people",
  editMacros: "Your level cannot edit saved replies",
  editHelp: "Your level cannot edit help articles",
  editBotSources: "Your level cannot edit what the chatbot reads",
  editBot: "Your level cannot change the chatbot",
  viewWidget: "Your level cannot open the chat window setup",
  editWidget: "Your level cannot change the chat window",
  editSettings: "Your level cannot change support settings",
  manageWebsites: "Your level cannot change websites",
  manageTeam: "Your level cannot manage the support team",
  viewWorkload: "Your level cannot see the team workload",
  escalate: "Your level does not pass conversations upward; assign the conversation instead",
  takeEscalated: "Your level cannot take a conversation that was passed upward",
};

/** The browser sends the sign-in cookie on its own, so a request that names another site as its origin is refused. */
async function fromElsewhere() {
  const origin = (await headers()).get("origin");
  return origin !== null && origin !== new URL(settings().APP_URL).origin;
}

/** Signed-in support member, for what is not tied to one website: the websites themselves, presence and the inbox pulse. */
export async function requireSupportMember(needs?: BooleanPermission): Promise<Granted | Refused> {
  if (await fromElsewhere()) return refuse(forbidden("This request did not come from InvizoCRM."));
  const result = await readContext();
  if (result.state !== "ok") {
    return refuse(NextResponse.json({ error: "Sign in to continue.", code: result.state }, { status: 401 }));
  }
  const { context } = result;
  const member = await supportMember(context);
  if (!member) return refuse(forbidden("You do not have access to support."));
  if (needs && !member.permissions[needs]) return refuse(forbidden(REFUSALS[needs]));
  return {
    error: null,
    userId: context.user.id,
    displayName: context.user.name,
    workspaceId: context.workspaceId,
    context,
    ...member,
  };
}

/** The same, for one website of the workspace. A website of another workspace reads as not found. */
export async function requireSupportAccess(
  websiteIdRaw: unknown,
  needs?: BooleanPermission,
): Promise<(Granted & { tenant: Tenant }) | (Refused & { tenant: null })> {
  const access = await requireSupportMember();
  if (access.error) return { ...access, tenant: null };
  const websiteId = typeof websiteIdRaw === "string" ? Number(websiteIdRaw) : websiteIdRaw;
  const website =
    typeof websiteId === "number" && Number.isInteger(websiteId) && websiteId > 0 && websiteId < 2 ** 31
      ? await access.context.db.website.findFirst({
          where: { id: websiteId, workspaceId: access.workspaceId },
          select: { id: true },
        })
      : null;
  if (!website) {
    return { ...refuse(NextResponse.json({ error: "Website not found" }, { status: 404 })), tenant: null };
  }
  if (needs && !access.permissions[needs]) return { ...refuse(forbidden(REFUSALS[needs])), tenant: null };
  return { ...access, tenant: requireTenant({ workspaceId: access.workspaceId, websiteId: website.id }) };
}
