import { z } from "zod";
import { api, forbidden, readBody } from "@/lib/http/api";
import { workspaceDb } from "@/lib/db";
import { supportAsker } from "@/lib/support/access";
import { pickReviews } from "@/lib/support-bot/review";
import { listReviews } from "@/lib/support-bot/review-data";

export const GET = api(async ({ context }) => listReviews(await supportAsker(context)));

const input = z.union([
  z.object({ action: z.literal("pick") }),
  z.object({ action: z.literal("random"), random: z.number().int().min(0).max(50) }),
]);
export const POST = api(async ({ request, context }) => {
  const { permissions } = await supportAsker(context);
  if (!permissions.editBot) throw forbidden();
  const body = await readBody(request, input);
  const { workspaceId } = context;
  if (body.action === "pick") return { picked: await pickReviews(workspaceId, { tell: false }) };
  await workspaceDb(workspaceId).supportWorkspaceSettings.upsert({
    where: { workspaceId },
    create: { workspaceId, reviewRandom: body.random },
    update: { reviewRandom: body.random },
  });
  return { random: body.random };
});
