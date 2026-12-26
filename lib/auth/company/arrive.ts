import type { CompanySignIn } from "@prisma/client";
import { mayCreatePeople } from "@/lib/auth/company/config";
import { normalEmail } from "@/lib/auth/tokens";
import { logSignIn } from "@/lib/auth/log";
import { systemDb } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { ApiError } from "@/lib/http/errors";

/** Who a provider or directory says is signing in. */
export type Identity = { subject: string; email: string | null; emailVerified: boolean; name: string; groups: string[] };

/** One text for every refusal, so a stranger learns nothing about who is in the agency. */
export const refusedSignIn = () =>
  new ApiError(403, "company_refused", "This account has no access here. Ask an admin of your agency.");

/**
 * Finds or creates the person behind an identity and updates their teams. An identity only ever leads into the
 * workspace whose system vouches for it; the session is limited to that workspace.
 */
export async function arrive(company: CompanySignIn, identity: Identity, headers: Headers | undefined): Promise<string> {
  const { workspaceId } = company;
  const providerId = `company:${workspaceId}`;
  const email = identity.email ? normalEmail(identity.email) : null;
  const linked = await systemDb().account.findUnique({
    where: { providerId_accountId: { providerId, accountId: identity.subject } },
  });
  // An address the provider did not check could belong to anybody, so it neither joins nor creates an account.
  if (!linked && (!email || !identity.emailVerified)) throw refusedSignIn();
  const user = linked
    ? await systemDb().user.findUnique({ where: { id: linked.userId } })
    : await systemDb().user.findUnique({ where: { email: email! } });
  const member = user
    ? await systemDb().membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: user.id } } })
    : null;
  if (!member && !(company.createPeople && mayCreatePeople())) throw refusedSignIn();
  if (member?.deactivatedAt) {
    await logSignIn(member.userId, company.method, "deactivated", headers, workspaceId);
    throw refusedSignIn();
  }
  return systemDb().$transaction(async (tx) => {
    const name = identity.name.trim().slice(0, 120) || email!.split("@")[0];
    const person = user ?? (await tx.user.create({ data: { name, email: email!, emailVerified: true } }));
    if (!linked) await tx.account.create({ data: { userId: person.id, providerId, accountId: identity.subject } });
    if (!member) {
      const created = await tx.membership.create({ data: { workspaceId, userId: person.id } });
      const roles = await tx.role.findMany({ where: { workspaceId, id: { in: company.roleIds } } });
      await tx.memberRole.createMany({ data: roles.map((role) => ({ workspaceId, membershipId: created.id, roleId: role.id })) });
      await recordChange(
        tx,
        workspaceId,
        { kind: "PERSON", id: person.id, name: person.name },
        "joined",
        { type: "person", id: person.id, label: person.name },
        { through: { from: null, to: company.label } },
      );
    }
    // Teams named in the list follow the groups. Teams an admin gave by hand stay.
    const map = Object.entries((company.teamMap ?? {}) as Record<string, string>);
    if (map.length) {
      const groups = new Set(identity.groups.map((group) => group.toLowerCase()));
      const wanted = new Set(map.filter(([group]) => groups.has(group.toLowerCase())).map(([, teamId]) => teamId));
      const mapped = [...new Set(map.map(([, teamId]) => teamId))];
      const teams = await tx.team.findMany({ where: { workspaceId, id: { in: mapped } }, select: { id: true } });
      const lost = teams.filter((team) => !wanted.has(team.id)).map((team) => team.id);
      await tx.teamMember.deleteMany({ where: { workspaceId, userId: person.id, teamId: { in: lost } } });
      await tx.membership.updateMany({
        where: { workspaceId, userId: person.id, defaultTeamId: { in: lost } },
        data: { defaultTeamId: null },
      });
      await tx.teamMember.createMany({
        data: teams.filter((team) => wanted.has(team.id)).map((team) => ({ workspaceId, teamId: team.id, userId: person.id })),
        skipDuplicates: true,
      });
    }
    return person.id;
  });
}
