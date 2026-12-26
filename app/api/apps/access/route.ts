import { requireSettings } from "@/lib/access/require";
import { appAccessInput, readAppAccess, saveAppAccess } from "@/lib/apps/connections";
import { api, readBody } from "@/lib/http/api";

/** Whether AI apps may connect to this workspace, and which roles may connect one. */
export const GET = api(async ({ context }) => {
  requireSettings(context, "developers");
  return readAppAccess(context.workspaceId);
});

export const PUT = api(async ({ request, context }) => {
  await saveAppAccess(context, await readBody(request, appAccessInput));
});
