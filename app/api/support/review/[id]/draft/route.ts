import { api } from "@/lib/http/api";
import { supportAsker } from "@/lib/support/access";
import { draftFromReview } from "@/lib/support-bot/review-data";

export const POST = api<{ id: string }>(async ({ context, params }) => draftFromReview(await supportAsker(context), params.id));
