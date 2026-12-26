import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { dismissFailedJobs, listFailedJobs, retryFailedJobs } from "@/lib/queue/failed";

/** Failed background work by cause. The data of a job stays on the server, because it can hold personal details. */
export const GET = api(async ({ context }) => {
  requireSettings(context, "jobs");
  return { groups: await listFailedJobs(context.workspaceId) };
});

const choice = z.object({ name: z.string().max(100), error: z.string().max(1_000), action: z.enum(["retry", "dismiss"]) });
export const POST = api(async ({ request, context }) => {
  requireSettings(context, "jobs");
  const { action, ...cause } = await readBody(request, choice);
  return { count: await (action === "retry" ? retryFailedJobs : dismissFailedJobs)(context.workspaceId, cause) };
});
