import { api } from "@/lib/http/api";
import { searchCards } from "@/lib/properties/cards";
import { supportAsker } from "@/lib/support/access";

/** Homes on the market this person can send as a card. */
export const GET = api(async ({ request, context }) => {
  await supportAsker(context);
  return { homes: await searchCards(context.db, context.access, new URL(request.url).searchParams.get("q") ?? "") };
});
