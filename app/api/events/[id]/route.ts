import { api, readBody } from "@/lib/http/api";
import { eventChange, getEvent, updateEvent } from "@/lib/calendar/events";

export const GET = api<{ id: string }>(async ({ context, params }) => getEvent(context, params.id));

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  await updateEvent(context, params.id, await readBody(request, eventChange));
});
