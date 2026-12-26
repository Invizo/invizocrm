import type { Metadata } from "next";
import { NoAccess, NotFoundState } from "@/components/crm/page-state";
import { PipelineEditor } from "@/components/settings/pipeline-editor";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { workspaceDb } from "@/lib/db";
import { readPipelines } from "@/lib/deals/pipelines";
import { colleagues } from "@/lib/records/colleagues";

export const metadata: Metadata = { title: "Pipeline" };

export default async function PipelinePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, context] = await Promise.all([params, getCrmContext()]);
  if (!maySettings(context.access, "pipelines")) return <NoAccess />;
  const [pipelines, { people }] = await Promise.all([readPipelines(workspaceDb(context.workspaceId)), colleagues(context)]);
  const pipeline = pipelines.find((entry) => entry.id === id);
  if (!pipeline) return <NotFoundState />;
  return <PipelineEditor initial={pipeline} people={people.map(({ id: userId, name }) => ({ id: userId, name }))} />;
}
