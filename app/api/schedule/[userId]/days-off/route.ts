import { api, readBody } from "@/lib/http/api";
import { addDayOff, dayOffInput } from "@/lib/calendar/schedule";

export const POST = api<{ userId: string }>(async ({ request, context, params }) => {
  await addDayOff(context, params.userId, await readBody(request, dayOffInput));
});
