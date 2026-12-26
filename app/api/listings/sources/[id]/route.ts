import { api, readBody } from "@/lib/http/api";
import { readSource, saveSource, sourceInput } from "@/lib/listings/sources";

type Params = { id: string };
export const GET = api<Params>(({ context, params }) => readSource(context, params.id));
export const PUT = api<Params>(async ({ request, context, params }) =>
  saveSource(context, params.id, await readBody(request, sourceInput)),
);
