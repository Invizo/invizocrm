import { beginConnect, connectInput } from "@/lib/calendar/outside/accounts";
import { connectAnswer } from "@/lib/calendar/outside/connect-answer";
import { api, readBody } from "@/lib/http/api";

export const POST = api(async ({ request, context }) =>
  connectAnswer(await beginConnect(context, (await readBody(request, connectInput)).provider)),
);
