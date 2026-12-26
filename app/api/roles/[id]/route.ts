import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { deleteRole, roleInput, saveRole } from "@/lib/workspace/roles";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  requireSettings(context, "roles");
  await saveRole(context, params.id, await readBody(request, roleInput));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  requireSettings(context, "roles");
  await deleteRole(context, params.id);
});
