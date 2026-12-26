import { api, readBody } from "@/lib/http/api";
import { layoutInput, saveLayout } from "@/lib/today/widget-data";

export const PATCH = api(async ({ request, context }) => {
  await saveLayout(context, await readBody(request, layoutInput));
  return { ok: true };
});
