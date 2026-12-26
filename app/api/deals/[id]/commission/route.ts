import { commissionInput, readCommission, saveCommission } from "@/lib/deals/commission";
import { api, readBody } from "@/lib/http/api";

export const GET = api<{ id: string }>(async ({ context, params }) => ({
  commission: await readCommission(context, params.id),
}));

export const PUT = api<{ id: string }>(async ({ request, context, params }) => {
  await saveCommission(context, params.id, await readBody(request, commissionInput));
});
