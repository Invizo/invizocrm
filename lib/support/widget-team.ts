import { workspaceDb } from "@/lib/db";
import { ONLINE_WINDOW_MS } from "@/lib/support/presence";
import type { Tenant } from "@/lib/support/tenant";
import { supportPeople } from "@/lib/support/websites";

export const MAX_FACES = 3;

/** A teammate as a visitor may see them: a photo, or the first letter of a name. Never a name or an address. */
export type Face = { image: string; initial?: string } | { initial: string };
export type PublicTeam = {
  faces: Face[];
  online: boolean;
  /** When somebody was last active; null when nobody ever was. */ lastActiveAt: string | null;
};

// After the people responsible for the website come those whose work is answering; admins without a level come last.
const ORDER = ["manager", "agent", "junior"] as const;

/**
 * What the chat header says about who answers. Availability is one line about the team as a whole; faces are
 * looked up only when the website turned them on, those responsible for it first.
 */
export async function publicTeam(tenant: Tenant, showFaces: boolean, now = new Date()): Promise<PublicTeam> {
  const db = workspaceDb(tenant.workspaceId);
  const members = await db.membership.findMany({
    where: supportPeople(tenant.workspaceId),
    select: { userId: true, supportLevel: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const presence = members.length
    ? await db.supportPresence.findMany({
        where: { workspaceId: tenant.workspaceId, userId: { in: members.map((m) => m.userId) } },
        select: { userId: true, lastSeenAt: true, status: true },
      })
    : [];
  const { withinBusinessHours } = await import("@/lib/support/presence");
  const { websiteRules } = await import("@/lib/support/effective-settings");
  const { hours } = await websiteRules(tenant);
  // Online while a teammate is present or the website's support hours are open.
  const online =
    withinBusinessHours(hours, now) ||
    presence.some((p) => p.status === "ONLINE" && now.getTime() - p.lastSeenAt.getTime() < ONLINE_WINDOW_MS);
  const latest = presence.reduce<Date | null>((max, p) => (!max || p.lastSeenAt > max ? p.lastSeenAt : max), null);
  const team: PublicTeam = { faces: [], online, lastActiveAt: latest?.toISOString() ?? null };
  if (!showFaces) return team;

  const responsible = new Set(
    (
      await db.supportWebsiteMember.findMany({
        where: { websiteId: tenant.websiteId, workspaceId: tenant.workspaceId },
        select: { userId: true },
      })
    ).map((r) => r.userId),
  );
  const rank = (m: (typeof members)[number]) =>
    responsible.has(m.userId) ? 0 : m.supportLevel ? ORDER.indexOf(m.supportLevel) + 1 : ORDER.length + 1;
  const shown = [...members].sort((a, b) => rank(a) - rank(b));
  const users = new Map(
    (
      await db.user.findMany({ where: { id: { in: shown.map((m) => m.userId) } }, select: { id: true, name: true, image: true } })
    ).map((u) => [u.id, u]),
  );
  for (const member of shown) {
    if (team.faces.length === MAX_FACES) break;
    const user = users.get(member.userId);
    const src = user?.image?.startsWith("https://") || user?.image?.startsWith("http://") ? user.image : null;
    const initial = user?.name
      ?.trim()
      .match(/\p{L}|\p{N}/u)?.[0]
      ?.toUpperCase();
    if (src) team.faces.push(initial ? { image: src, initial } : { image: src });
    else if (initial) team.faces.push({ initial });
  }
  return team;
}
