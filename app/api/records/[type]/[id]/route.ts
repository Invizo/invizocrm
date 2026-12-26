import { dealInput, updateDeal } from "@/lib/deals/deals";
import { api, readBody } from "@/lib/http/api";
import { deleteRecord, getRecord, updateRecord } from "@/lib/records/engine";
import { definitionFromPath, recordInput } from "@/lib/records/requests";

type Params = { type: string; id: string };

export const GET = api<Params>(async ({ context, params }) => getRecord(context, definitionFromPath(params.type), params.id));

export const PATCH = api<Params>(async ({ request, context, params }) => {
  const definition = definitionFromPath(params.type);
  if (definition.type === "deal") await updateDeal(context, params.id, await readBody(request, dealInput));
  else await updateRecord(context, definition, params.id, await readBody(request, recordInput));
});

export const DELETE = api<Params>(async ({ context, params }) => {
  await deleteRecord(context, definitionFromPath(params.type), params.id);
});
