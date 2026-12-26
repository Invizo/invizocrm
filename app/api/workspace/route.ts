import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { updateWorkspace, workspaceUpdate } from "@/lib/workspace/settings";

export const PATCH = api(async ({ request, context }) => {
  requireSettings(context, "workspace");
  await updateWorkspace(context, await readBody(request, workspaceUpdate));
});
