import type { CrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { mayConnect } from "@/lib/apps/connections";
import type { DeveloperPage } from "@/lib/nav/pages";

/**
 * The pages of the Developers section this person may use. MCP is for everyone who may connect an AI app, and for
 * admins, who allow it. API and Integrations are for admins. Nobody gets the section while an admin sees the
 * workspace as someone else: a connection is made by the person themselves.
 */
export async function developerPages(
  context: Pick<CrmContext, "workspaceId" | "access" | "workspace" | "acting">,
): Promise<DeveloperPage[]> {
  if (context.acting) return [];
  const admin = maySettings(context.access, "developers");
  const pages: DeveloperPage[] = [];
  if (admin || (await mayConnect(context))) pages.push("mcp");
  // Keys, webhooks and the connections to outside services belong to the workspace, so admins manage them.
  if (admin) pages.push("api", "integrations");
  return pages;
}
