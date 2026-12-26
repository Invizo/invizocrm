import { changeOffer, offerChange, removeOffer } from "@/lib/deals/offers";
import { api, readBody } from "@/lib/http/api";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  await changeOffer(context, params.id, await readBody(request, offerChange));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await removeOffer(context, params.id);
});
