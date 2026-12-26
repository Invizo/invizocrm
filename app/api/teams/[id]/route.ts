import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { deleteTeam, saveTeam, teamInput } from "@/lib/workspace/teams";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  requireSettings(context, "people");
  await saveTeam(context, params.id, await readBody(request, teamInput));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  requireSettings(context, "people");
  await deleteTeam(context, params.id);
});
