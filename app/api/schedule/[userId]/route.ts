import { api, readBody } from "@/lib/http/api";
import { readSchedule, saveSchedule, scheduleInput } from "@/lib/calendar/schedule";

export const GET = api<{ userId: string }>(async ({ context, params }) => readSchedule(context, params.userId));

export const PUT = api<{ userId: string }>(async ({ request, context, params }) => {
  await saveSchedule(context, params.userId, await readBody(request, scheduleInput));
});
