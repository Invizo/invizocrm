import { dealOffers, makeOffer, offerInput } from "@/lib/deals/offers";
import { api, readBody } from "@/lib/http/api";

export const GET = api<{ id: string }>(async ({ context, params }) => dealOffers(context, params.id));

export const POST = api<{ id: string }>(async ({ request, context, params }) => ({
  id: await makeOffer(context, params.id, await readBody(request, offerInput)),
}));
