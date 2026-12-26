import { api, readBody } from "@/lib/http/api";
import { actInput, actOnSource } from "@/lib/listings/sources";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  actOnSource(context, params.id, await readBody(request, actInput)),
);
