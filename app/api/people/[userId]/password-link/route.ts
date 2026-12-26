import { requireSettings } from "@/lib/access/require";
import { api } from "@/lib/http/api";
import { limitUse } from "@/lib/security/rate-limit";
import { sendPasswordLink } from "@/lib/workspace/people";

export const POST = api<{ userId: string }>(async ({ context, params }) => {
  requireSettings(context, "people");
  await limitUse(`password-link:${context.workspaceId}`, 30, 3600);
  await sendPasswordLink(context, params.userId);
});
