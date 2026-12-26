import { api, readBody } from "@/lib/http/api";
import { listSources, saveSource, sourceInput } from "@/lib/listings/sources";

export const GET = api(async ({ context }) => ({ sources: await listSources(context) }));
export const POST = api(async ({ request, context }) => saveSource(context, null, await readBody(request, sourceInput)));
