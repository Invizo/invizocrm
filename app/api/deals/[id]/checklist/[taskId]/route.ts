import { changeStep, stepChange } from "@/lib/deals/checklist";
import { api, readBody } from "@/lib/http/api";

export const PATCH = api<{ id: string; taskId: string }>(async ({ request, context, params }) => {
  await changeStep(context, params.id, params.taskId, await readBody(request, stepChange));
});
