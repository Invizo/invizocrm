import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { countAffected, PERIODS, readPeriods, savePeriods } from "@/lib/operations/retention";

const days = z.union([z.literal([...PERIODS]), z.null()]);
const periods = z.object({ leads: days, conversations: days, logs: days });

export const GET = api(async ({ context }) => {
  requireSettings(context, "workspace");
  const saved = await readPeriods(context.workspaceId);
  return { periods: saved, mayChange: context.access.admin };
});

/** Says how much the given periods would remove now. Changes nothing. */
export const POST = api(async ({ request, context }) => {
  requireSettings(context, "workspace");
  return countAffected(context.workspaceId, await readBody(request, periods));
});

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "workspace");
  const { confirmed, ...next } = await readBody(request, periods.extend({ confirmed: z.boolean() }));
  await savePeriods(context, next, confirmed);
});
