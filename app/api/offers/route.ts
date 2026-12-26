import { listOffers, offerQuery } from "@/lib/deals/offers";
import { api } from "@/lib/http/api";
import { invalid } from "@/lib/http/errors";

export const GET = api(async ({ request, context }) => {
  const query = offerQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) throw invalid("This list cannot be filtered that way.");
  return { offers: await listOffers(context, query.data) };
});
