import { requireSettings } from "@/lib/access/require";
import { cancelInvitation, resendInvitation } from "@/lib/auth/join";
import { api, notFound } from "@/lib/http/api";
import { limitUse } from "@/lib/security/rate-limit";

/** Sends the invitation again with a new link. The earlier link stops working. */
export const POST = api<{ id: string }>(async ({ context, params }) => {
  requireSettings(context, "people");
  await limitUse(`invite:${context.workspaceId}`, 60, 3600);
  const inviter = { workspaceId: context.workspaceId, workspaceName: context.workspace.name, actor: context.actor };
  if (!(await resendInvitation(inviter, params.id))) throw notFound("This invitation");
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  requireSettings(context, "people");
  if (!(await cancelInvitation(context.workspaceId, params.id))) throw notFound("This invitation");
});
