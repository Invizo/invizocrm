import { z } from "zod";
import { cancelAppointment, moveAppointment } from "@/lib/calendar/appointment";
import { openApi, readBody } from "@/lib/http/api";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";

const change = z.object({ token: z.string().max(200), start: z.iso.datetime({ offset: true }).nullable() });

/** A contact moves or, without a time, cancels their appointment from the link in the email. */
export const POST = openApi(async ({ request }) => {
  await limitUse(`appointment:${callerAddress(request)}`, 30, 600);
  const { token, start } = await readBody(request, change);
  if (start) await moveAppointment(token, new Date(start));
  else await cancelAppointment(token);
});
