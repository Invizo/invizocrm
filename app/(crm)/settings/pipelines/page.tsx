import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { PipelinesSettings } from "@/components/settings/pipelines-settings";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { workspaceDb } from "@/lib/db";
import { readLostReasons, readPipelines } from "@/lib/deals/pipelines";

export const metadata: Metadata = { title: "Pipelines" };

export default async function PipelinesPage() {
  const { access, workspaceId } = await getCrmContext();
  if (!maySettings(access, "pipelines")) return <NoAccess />;
  const db = workspaceDb(workspaceId);
  const [pipelines, lostReasons] = await Promise.all([readPipelines(db), readLostReasons(db)]);
  return <PipelinesSettings initial={{ pipelines, lostReasons }} />;
}
