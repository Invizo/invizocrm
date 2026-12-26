import { requireSettings } from "@/lib/access/require";
import { orderInput, orderPipelines } from "@/lib/deals/pipelines";
import { api, readBody } from "@/lib/http/api";

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "pipelines");
  await orderPipelines(context, (await readBody(request, orderInput)).ids);
});
