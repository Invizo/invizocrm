import { requireSettings } from "@/lib/access/require";
import { reasonsInput, saveLostReasons } from "@/lib/deals/pipelines";
import { api, readBody } from "@/lib/http/api";

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "pipelines");
  await saveLostReasons(context, (await readBody(request, reasonsInput)).reasons);
});
