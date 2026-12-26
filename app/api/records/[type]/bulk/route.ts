import { api, readBody } from "@/lib/http/api";
import { bulkChange } from "@/lib/records/engine";
import { bulkInput, definitionFromPath } from "@/lib/records/requests";

export const POST = api<{ type: string }>(async ({ request, context, params }) =>
  bulkChange(context, definitionFromPath(params.type), await readBody(request, bulkInput)),
);
