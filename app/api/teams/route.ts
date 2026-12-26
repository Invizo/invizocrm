import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { listTeams, saveTeam, teamInput } from "@/lib/workspace/teams";

export const GET = api(async ({ context }) => {
  requireSettings(context, "people");
  const [teams, websites] = await Promise.all([
    listTeams(context.workspaceId),
    context.db.website.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return { teams, websites };
});

export const POST = api(async ({ request, context }) => {
  requireSettings(context, "people");
  return { id: await saveTeam(context, null, await readBody(request, teamInput)) };
});
