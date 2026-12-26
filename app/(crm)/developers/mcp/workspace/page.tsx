import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { McpWorkspace } from "@/components/developers/mcp-workspace";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { appSignInOn } from "@/lib/apps/provider";

export const metadata: Metadata = { title: "AI apps of the workspace" };

/** For admins: whether AI apps may connect, who may connect one, every connection and the registered apps. */
export default async function McpWorkspacePage() {
  const context = await getCrmContext();
  if (context.acting || !maySettings(context.access, "developers")) return <NoAccess />;
  return <McpWorkspace signInOn={appSignInOn()} />;
}
