import { api } from "@/lib/http/api";
import { listNotifications, markRead } from "@/lib/records/notifications";

export const GET = api(async ({ context }) => listNotifications(context));

/** Marks everything as read. An admin logged in as someone else does not read for them. */
export const POST = api(async ({ context }) => {
  if (!context.acting) await markRead(context);
});
