import { z } from "zod";
import { openApi, readBody } from "@/lib/http/api";
import { VISITOR_LANGUAGES } from "@/lib/i18n/locales";
import { bookViewing } from "@/lib/intake/answer";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";

const choice = z.object({
  token: z.string().max(200),
  start: z.iso.datetime({ offset: true }),
  lang: z.enum(VISITOR_LANGUAGES).optional(),
});

/** Somebody chooses a viewing time from the link in the first answer. */
export const POST = openApi(async ({ request }) => {
  await limitUse(`viewing:${callerAddress(request)}`, 30, 600);
  const { token, start, lang } = await readBody(request, choice);
  return bookViewing(token, new Date(start), lang);
});
