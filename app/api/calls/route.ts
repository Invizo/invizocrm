import { api, readBody } from "@/lib/http/api";
import { callInput, logCall } from "@/lib/calendar/tasks";

export const POST = api(async ({ request, context }) => ({ id: await logCall(context, await readBody(request, callInput)) }));
