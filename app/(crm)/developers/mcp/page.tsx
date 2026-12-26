import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { McpMine } from "@/components/developers/mcp-mine";
import { getCrmContext } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { mayConnect, readAppAccess } from "@/lib/apps/connections";
import { appSignInOn, mcpAddress } from "@/lib/apps/provider";

export const metadata: Metadata = { title: "AI apps" };

/** Where a person connects their own AI app. While access is off, the page says so and names who can allow it. */
export default async function McpPage() {
  const context = await getCrmContext();
  if (context.acting) return <NoAccess />;
  const access = await readAppAccess(context.workspaceId);
  const admin = maySettings(context.access, "developers");
  // Access is on, but for other roles than this person's.
  if (!admin && access.allowed && !(await mayConnect(context, access))) return <NoAccess />;
  const admins = access.allowed
    ? []
    : await context.db.membership.findMany({
        where: { kind: "ADMIN", deactivatedAt: null },
        select: { user: { select: { name: true } } },
        orderBy: { createdAt: "asc" },
        take: 3,
      });
  return (
    <McpMine
      address={mcpAddress()}
      admin={admin}
      allowed={access.allowed}
      signInOn={appSignInOn()}
      admins={admins.map((one) => one.user.name)}
    />
  );
}
