import { answerUntold, tellInput } from "@/lib/calendar/events";
import { api, readBody } from "@/lib/http/api";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  answerUntold(context, params.id, await readBody(request, tellInput)),
);
