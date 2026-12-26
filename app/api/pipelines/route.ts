import { z } from "zod";
import { levelOf, maySettings } from "@/lib/access/permissions";
import { requireSettings } from "@/lib/access/require";
import { workspaceTx } from "@/lib/db";
import { addPipeline, readLostReasons, readPipelines } from "@/lib/deals/pipelines";
import { api, readBody } from "@/lib/http/api";
import { forbidden } from "@/lib/http/errors";

/** Everyone who sees deals needs the stages; whoever sets them up needs them too. */
export const GET = api(async ({ context }) => {
  if (levelOf(context.access, "deal", "read") === "no" && !maySettings(context.access, "pipelines")) throw forbidden();
  return workspaceTx(context.workspaceId, async (db) => ({
    pipelines: await readPipelines(db),
    lostReasons: await readLostReasons(db),
  }));
});

const input = z.object({ name: z.string().trim().min(1, "Enter a name.").max(60) });

export const POST = api(async ({ request, context }) => {
  requireSettings(context, "pipelines");
  return { id: await addPipeline(context, (await readBody(request, input)).name) };
});
