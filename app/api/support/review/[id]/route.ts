import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { supportAsker } from "@/lib/support/access";
import { judge } from "@/lib/support-bot/review-data";
import { SERIOUS } from "@/lib/support-bot/review-signs";

const input = z.object({
  verdict: z.enum(["right", "unclear", "wrong"]),
  turnId: z.string().max(50).nullish(),
  note: z.string().max(2_000).optional(),
  serious: z.enum(SERIOUS).nullish(),
});
export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  await judge(await supportAsker(context), params.id, await readBody(request, input));
  return { ok: true };
});
