import { api, readBody } from "@/lib/http/api";
import { startInput, startRun } from "@/lib/moves/espocrm/connection";

export const POST = api(async ({ request, context }) => startRun(context, await readBody(request, startInput)));
