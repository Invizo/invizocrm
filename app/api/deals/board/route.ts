import { board } from "@/lib/deals/deals";
import { api } from "@/lib/http/api";
import { listQueryOf } from "@/lib/records/requests";

/** `?pipeline=…` and the filters of the list. */
export const GET = api(async ({ request, context }) =>
  board(context, new URL(request.url).searchParams.get("pipeline") ?? "", listQueryOf(request.url)),
);
