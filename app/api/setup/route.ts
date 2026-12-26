import { z } from "zod";
import { completeSetup } from "@/lib/auth/join";
import { openApi, readBody } from "@/lib/http/api";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";
import { workspaceFields } from "@/lib/workspace/settings";

const body = z.object({
  token: z.string().max(200),
  name: z.string().trim().min(1, "Enter your name.").max(120),
  email: z.email("Enter an email address."),
  password: z.string().max(200),
  workspace: workspaceFields,
});

export const POST = openApi(async ({ request }) => {
  await limitUse(`setup:${callerAddress(request)}`, 20, 900);
  const { workspace, ...person } = await readBody(request, body);
  const { name: workspaceName, ...rest } = workspace;
  return completeSetup({ ...person, ...rest, workspaceName });
});
