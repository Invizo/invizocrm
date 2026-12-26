import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import { invite } from "@/lib/auth/join";
import { api, readBody } from "@/lib/http/api";
import { limitUse } from "@/lib/security/rate-limit";
import { membershipInput } from "@/lib/workspace/people";

export const POST = api(async ({ request, context }) => {
  requireSettings(context, "people");
  const input = await readBody(request, membershipInput.extend({ email: z.email("Enter an email address.") }));
  await limitUse(`invite:${context.workspaceId}`, 60, 3600);
  const { id } = await invite(
    { workspaceId: context.workspaceId, workspaceName: context.workspace.name, actor: context.actor },
    input,
  );
  return { id };
});
