import { decideOffer, decision } from "@/lib/deals/offers";
import { api, readBody } from "@/lib/http/api";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  decideOffer(context, params.id, await readBody(request, decision)),
);
