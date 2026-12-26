import { api } from "@/lib/http/api";
import { cancelEvent } from "@/lib/calendar/events";

export const POST = api<{ id: string }>(async ({ context, params }) => {
  await cancelEvent(context, params.id);
});
