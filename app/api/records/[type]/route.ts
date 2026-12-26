import { createDeal, dealInput } from "@/lib/deals/deals";
import { api, readBody } from "@/lib/http/api";
import { createRecord, listRecords } from "@/lib/records/engine";
import { definitionFromPath, listQueryOf, recordInput } from "@/lib/records/requests";

export const GET = api<{ type: string }>(async ({ request, context, params }) =>
  listRecords(context, definitionFromPath(params.type), listQueryOf(request.url)),
);

export const POST = api<{ type: string }>(async ({ request, context, params }) => {
  const definition = definitionFromPath(params.type);
  if (definition.type === "deal") return { id: await createDeal(context, await readBody(request, dealInput)) };
  return { id: await createRecord(context, definition, await readBody(request, recordInput)) };
});
