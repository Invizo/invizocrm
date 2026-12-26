import { api, readBody } from "@/lib/http/api";
import { mappingInput } from "@/lib/listings/shape";
import { saveMapping } from "@/lib/listings/sources";

export const PUT = api<{ id: string }>(async ({ request, context, params }) =>
  saveMapping(context, params.id, await readBody(request, mappingInput)),
);
