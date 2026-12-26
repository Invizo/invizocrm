import { api } from "@/lib/http/api";
import { removeDayOff } from "@/lib/calendar/schedule";

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await removeDayOff(context, params.id);
});
