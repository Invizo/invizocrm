import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import { workspaceDb } from "@/lib/db";
import { archivePipeline, pipelineInput, readPipelines, savePipeline } from "@/lib/deals/pipelines";
import { api, readBody } from "@/lib/http/api";

type Params = { id: string };

export const PUT = api<Params>(async ({ request, context, params }) => {
  requireSettings(context, "pipelines");
  await savePipeline(context, params.id, await readBody(request, pipelineInput));
  return (await readPipelines(workspaceDb(context.workspaceId))).find((pipeline) => pipeline.id === params.id);
});

const input = z.object({ archived: z.boolean() });

export const PATCH = api<Params>(async ({ request, context, params }) => {
  requireSettings(context, "pipelines");
  await archivePipeline(context, params.id, (await readBody(request, input)).archived);
});
