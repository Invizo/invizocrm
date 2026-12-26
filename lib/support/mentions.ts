import { workspaceDb } from "@/lib/db";
import { websiteCodes } from "@/lib/support/website-codes";
import { formatReference } from "@/lib/support/reference";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

type Member = { id: string; name: string };

/** People of the workspace who can open the inbox, by the name they show there. */
export async function teammatesOf(workspaceId: string): Promise<Member[]> {
  const db = workspaceDb(workspaceId);
  const rows = await db.membership.findMany({
    where: { workspaceId, deactivatedAt: null, OR: [{ kind: "ADMIN" }, { supportLevel: { not: null } }] },
    select: { user: { select: { id: true, name: true, email: true } } },
  });
  return rows.map((r) => ({ id: r.user.id, name: r.user.name?.trim() || r.user.email || "Teammate" }));
}

/** Teammates named as "@Name" in the text, longest names first so "Ann Lee" wins over "Ann". Never the author. */
export function mentionedIn(body: string, members: Member[], authorId: string | null): string[] {
  let rest = body.toLowerCase();
  const found = new Set<string>();
  for (const m of [...members].sort((a, b) => b.name.length - a.name.length)) {
    const token = `@${m.name.toLowerCase()}`;
    const at = rest.indexOf(token);
    if (at < 0) continue;
    const next = rest[at + token.length];
    if (next && /[\p{L}\p{N}]/u.test(next)) continue;
    // Blank the span so a shorter name inside it ("Ann" in "Ann Lee") is not counted too.
    rest = rest.slice(0, at) + " ".repeat(token.length) + rest.slice(at + token.length);
    if (m.id !== authorId) found.add(m.id);
  }
  return [...found];
}

export async function recordMentions(tenant: Tenant, input: { ticketId: string; body: string; authorId: string | null }) {
  const db = workspaceDb(tenant.workspaceId);
  const ids = mentionedIn(input.body, await teammatesOf(tenant.workspaceId), input.authorId);
  if (!ids.length) return 0;
  await db.supportMention.createMany({
    data: ids.map((userId) => ({
      ...tenantWhere(tenant),
      ticketId: input.ticketId,
      userId,
      byUserId: input.authorId,
      snippet: input.body.slice(0, 160),
    })),
  });
  return ids.length;
}

export async function unreadMentions(userId: string, workspaceId: string) {
  const db = workspaceDb(workspaceId);
  const rows = await db.supportMention.findMany({
    where: { userId, workspaceId, readAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const [codes, tickets, websites, authors] = await Promise.all([
    websiteCodes(workspaceId),
    db.supportTicket.findMany({
      where: { id: { in: rows.map((r) => r.ticketId) } },
      select: { id: true, number: true, subject: true },
    }),
    db.website.findMany({ where: { id: { in: rows.map((r) => r.websiteId) } }, select: { id: true, name: true } }),
    db.user.findMany({
      where: { id: { in: rows.map((r) => r.byUserId).filter((v): v is string => Boolean(v)) } },
      select: { id: true, name: true, email: true },
    }),
  ]);
  return rows.map((r) => {
    const ticket = tickets.find((t) => t.id === r.ticketId);
    const by = authors.find((a) => a.id === r.byUserId);
    return {
      id: r.id,
      ticketId: r.ticketId,
      websiteId: r.websiteId,
      websiteName: websites.find((a) => a.id === r.websiteId)?.name ?? "",
      number: ticket?.number ?? 0,
      reference: formatReference(codes.get(r.websiteId), ticket?.number ?? 0),
      subject: ticket?.subject ?? "",
      by: by?.name ?? by?.email ?? "A colleague",
      snippet: r.snippet,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

export async function markMentionRead(workspaceId: string, userId: string, id: string) {
  await workspaceDb(workspaceId).supportMention.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
}
