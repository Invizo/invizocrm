import { api, readBody } from "@/lib/http/api";
import { saveResultSettings, settingsInput } from "@/lib/results/results";

export const PATCH = api(async ({ request, context }) => {
  await saveResultSettings(context, await readBody(request, settingsInput));
  return { ok: true };
});
