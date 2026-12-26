import { api, readBody } from "@/lib/http/api";
import { createEvent, eventInput, listEvents, rangeQuery } from "@/lib/calendar/events";

export const GET = api(async ({ request, context }) => {
  const query = rangeQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
  return { events: await listEvents(context, query, { outside: true }) };
});

export const POST = api(async ({ request, context }) => ({
  id: await createEvent(context, await readBody(request, eventInput)),
}));
