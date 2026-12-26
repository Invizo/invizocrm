import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { listRoles, roleInput, saveRole } from "@/lib/workspace/roles";

export const GET = api(async ({ context }) => {
  requireSettings(context, "roles");
  const { baselineRoleId, removeCreated } = context.workspace;
  return { roles: await listRoles(context), baselineRoleId, removeCreated };
});

export const POST = api(async ({ request, context }) => {
  requireSettings(context, "roles");
  return { id: await saveRole(context, null, await readBody(request, roleInput)) };
});
