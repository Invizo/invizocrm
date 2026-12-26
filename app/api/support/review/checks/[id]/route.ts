import { z } from "zod";
import { workspaceDb } from "@/lib/db";
import { ApiError, api, readBody } from "@/lib/http/api";
import { supportAsker } from "@/lib/support/access";
import { supportBotModelCall } from "@/lib/support-bot/model-chain";
import { askAgain } from "@/lib/support-bot/review";
import { openCheck } from "@/lib/support-bot/review-data";

const input = z.object({ action: z.enum(["ask", "settle", "reopen"]) });
export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  const { action } = await readBody(request, input);
  const { check, tenant } = await openCheck(await supportAsker(context), params.id);
  if (action !== "ask") {
    const settledAt = action === "settle" ? new Date() : null;
    await workspaceDb(tenant.workspaceId).botCheck.update({ where: { id: check.id }, data: { settledAt } });
    return { ok: true };
  }
  const call = await supportBotModelCall(tenant.workspaceId);
  if (!call) throw new ApiError(503, "no_provider", "Connect an AI service in the support settings first.");
  await askAgain(tenant, { id: check.id, call });
  return { ok: true };
});
