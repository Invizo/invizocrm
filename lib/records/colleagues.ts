import { mayUseTeam, reaches } from "@/lib/access/permissions";
import type { CrmContext } from "@/lib/access/context";

export type Colleague = { id: string; name: string; assignable: boolean; mentionable: boolean };
export type TeamChoice = { id: string; name: string; usable: boolean };

/** The names record pages need: who is here, to whom this person may assign, and which teams they may set. */
export async function colleagues({ access, db }: CrmContext): Promise<{ people: Colleague[]; teams: TeamChoice[] }> {
  const [members, teams] = await Promise.all([
    db.membership.findMany({
      where: { deactivatedAt: null },
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    db.team.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return {
    people: members.map((member) => ({
      id: member.userId,
      name: member.user.name,
      assignable: reaches(access, "assign", member.userId),
      mentionable: reaches(access, "mention", member.userId),
    })),
    teams: teams.map((team) => ({ ...team, usable: mayUseTeam(access, team.id) })),
  };
}
