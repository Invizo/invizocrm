import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { accessInput, saveAccessSettings } from "@/lib/workspace/roles";

/** The baseline role for everyone, and whether people may delete what they just created. */
export const PATCH = api(async ({ request, context }) => {
  requireSettings(context, "roles");
  await saveAccessSettings(context, await readBody(request, accessInput));
});
