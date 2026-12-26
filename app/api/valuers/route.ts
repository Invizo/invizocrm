import { requireSettings } from "@/lib/access/require";
import { readValuers, saveValuers, valuersInput } from "@/lib/calendar/valuers";
import { api, readBody } from "@/lib/http/api";

export const GET = api(async ({ context }) => {
  requireSettings(context, "records");
  return readValuers(context);
});

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "records");
  await saveValuers(context, await readBody(request, valuersInput));
});
