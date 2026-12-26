import { calendarChange, changeCalendar } from "@/lib/calendar/outside/accounts";
import { api, readBody } from "@/lib/http/api";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) =>
  changeCalendar(context, params.id, await readBody(request, calendarChange)),
);
