/**
 * Who the chatbot may act for. Only a verified visitor: someone the website signed in with secure identity. Everything
 * here is read from the conversation; nothing the model or the visitor wrote is used.
 */
import { workspaceDb } from "@/lib/db";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

export type ActionVisitor = { userId: string | null; email: string | null; name: string | null; visitorId: string | null };

const USER_KEY = /^user-[0-9a-f]{32}$/;

/** Null when the conversation's visitor is not verified, which means no action runs for them. */
export async function verifiedVisitor(tenant: Tenant, ticketId: string, visitorKey: string): Promise<ActionVisitor | null> {
  if (!USER_KEY.test(visitorKey)) return null;
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, visitorKey, channel: "CHAT", ...tenantWhere(tenant) },
    select: { visitorId: true },
  });
  if (!ticket) return null;
  const identity = await db.supportIdentity.findUnique({
    where: { websiteId_userKey: { websiteId: tenant.websiteId, userKey: visitorKey } },
    select: { userId: true, email: true, name: true, verified: true },
  });
  // A user named by the page without a signature starts chats under that name, and that is all.
  if (!identity?.verified) return null;
  return { userId: identity.userId, email: identity.email, name: identity.name, visitorId: ticket.visitorId };
}
