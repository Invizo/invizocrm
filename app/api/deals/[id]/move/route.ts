import { moveDeal, moveInput } from "@/lib/deals/deals";
import { api, readBody } from "@/lib/http/api";

export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  await moveDeal(context, params.id, await readBody(request, moveInput));
});
