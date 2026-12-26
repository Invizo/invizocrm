import { api } from "@/lib/http/api";
import { readJson } from "@/lib/http/body";
import { findDuplicates } from "@/lib/records/duplicates";

/** Asked with POST, so emails and phone numbers stay out of addresses and server logs. */
export const POST = api<{ type: string }>(async ({ request, context }) => {
  const input = (await readJson(request).catch(() => ({}))) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 1000) : "");
  return {
    matches: await findDuplicates(context, {
      emails: [text(input.email), text(input.emails)],
      phones: [text(input.phone), text(input.phones)],
      exceptId: text(input.exceptId) || undefined,
    }),
  };
});
