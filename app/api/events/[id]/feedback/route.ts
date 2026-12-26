import { api, readBody } from "@/lib/http/api";
import { feedbackInput, giveFeedback } from "@/lib/calendar/events";

export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  await giveFeedback(context, params.id, await readBody(request, feedbackInput));
});
