import { forgetHealth } from "@/lib/integrations/health";
import type { CompanySignIn } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceTx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { invalid } from "@/lib/http/errors";
import { decrypt, encrypt } from "@/lib/security/encrypt";
import { isProduction, settings } from "@/lib/settings/env";
import { assertRoles } from "@/lib/workspace/people";

const text = (max = 300) => z.string().trim().max(max);
const attribute = text(100).regex(/^[A-Za-z][A-Za-z0-9;.-]*$/, "Not an attribute name.");

/** A provider on this computer may use http while developing. Everywhere else the connection must be encrypted. */
export const mayUseHttp = (url: URL) => !isProduction && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
const webAddress = text().refine((value) => {
  try {
    const url = new URL(value);
    return !url.username && (url.protocol === "https:" || (url.protocol === "http:" && mayUseHttp(url)));
  } catch {
    return false;
  }
}, "Enter an address that starts with https://.");

export const oidcConfig = z.object({
  issuer: webAddress,
  clientId: text().min(1, "Enter the client id."),
  scopes: text().default(""),
  groupClaim: text(200).default("groups"),
  /** For providers that never say whether an email was checked. A clear "not checked" is refused in any case. */
  trustEmail: z.boolean().default(false),
});
export const ldapConfig = z.object({
  /** ldaps:// is encrypted from the start; ldap:// is upgraded with StartTLS before anything is sent. */
  url: text().regex(/^ldaps?:\/\/[^/@\s]+$/i, "Enter an address like ldaps://directory.example.com."),
  certificate: text(20_000).default(""),
  bindDn: text().default(""),
  baseDn: text().min(1, "Enter where people are found."),
  filter: text(1_000).default(""),
  userAttribute: attribute.default("mail"),
  emailAttribute: attribute.default("mail"),
  nameAttribute: attribute.default("cn"),
  groupAttribute: attribute.default("memberOf"),
});
export type OidcConfig = z.infer<typeof oidcConfig>;
export type LdapConfig = z.infer<typeof ldapConfig>;

const shared = {
  enabled: z.boolean(),
  label: text(60).min(1, "Enter a name for the sign-in page."),
  /** Left out: the stored secret stays. */
  secret: z.string().max(2_000).optional(),
  createPeople: z.boolean(),
  roleIds: z.array(z.string()).max(50),
  teamMap: z.record(z.string().trim().min(1).max(300), z.string()),
  adminsOnlyPassword: z.boolean(),
};
export const companyInput = z.discriminatedUnion("method", [
  z.object({ method: z.literal("OIDC"), config: oidcConfig, ...shared }),
  z.object({ method: z.literal("LDAP"), config: ldapConfig, ...shared }),
]);
export type CompanyInput = z.infer<typeof companyInput>;

const purpose = (workspaceId: string) => `company-sign-in:${workspaceId}`;
export const secretOf = (row: Pick<CompanySignIn, "workspaceId" | "secret">): string =>
  row.secret ? decrypt(row.secret, purpose(row.workspaceId)) : "";
export const callbackAddress = () => `${settings().APP_URL}/api/auth/company/callback`;
export const signOutAddress = (workspaceId: string) => `${settings().APP_URL}/api/company-sign-in/${workspaceId}/sign-out`;

/** Input merged with the stored secret, for saving and for trying a connection before it is saved. */
export async function withSecret(workspaceId: string, input: CompanyInput): Promise<CompanySignIn> {
  const stored = await systemDb().companySignIn.findUnique({ where: { workspaceId } });
  const target = (row: { method: string; config: unknown }) => {
    const config = row.config as Partial<OidcConfig & LdapConfig>;
    return JSON.stringify([row.method, config.issuer, config.url, config.clientId, config.bindDn, config.certificate]);
  };
  const { secret, ...rest } = input;
  // A stored secret is only ever sent to where it was entered for. Otherwise a new address could collect it.
  if (secret === undefined && stored?.secret && target(stored) !== target(input))
    throw invalid("Enter the secret again, because the address or account changed.", {
      secret: "Enter it again, because the address or account changed.",
    });
  return {
    ...rest,
    workspaceId,
    secret: secret === undefined ? (stored?.secret ?? null) : secret ? encrypt(secret, purpose(workspaceId)) : null,
    updatedAt: new Date(),
  };
}

/**
 * Where strangers can open a workspace, their provider could claim anybody's email. People there are invited first,
 * which proves the address, and may then use the company's system.
 */
export const mayCreatePeople = (): boolean => !settings().PUBLIC_SIGN_UP;

export async function saveCompanySignIn(by: Pick<CrmContext, "workspaceId" | "actor">, input: CompanyInput): Promise<void> {
  if (input.createPeople && !mayCreatePeople())
    throw invalid("Invite people first. Accounts are not created here while public sign-up is on.", {
      createPeople: "Not available while public sign-up is on.",
    });
  const { workspaceId } = by;
  const { updatedAt: _unused, ...row } = await withSecret(workspaceId, input);
  await workspaceTx(workspaceId, async (tx) => {
    await assertRoles(tx, input.roleIds);
    const teamIds = [...new Set(Object.values(input.teamMap))];
    if ((await tx.team.count({ where: { id: { in: teamIds } } })) !== teamIds.length)
      throw invalid("One of these teams does not exist.");
    const before = await tx.companySignIn.findUnique({ where: { workspaceId } });
    const data = { ...row, config: input.config, teamMap: input.teamMap };
    await tx.companySignIn.upsert({ where: { workspaceId }, create: data, update: data });
    // The secret itself never reaches the history.
    const named = (value: typeof before | typeof data) => ({
      ...(value?.config as object),
      method: value?.method,
      enabled: value?.enabled,
      label: value?.label,
      createPeople: value?.createPeople,
      adminsOnlyPassword: value?.adminsOnlyPassword,
      groups: Object.keys((value?.teamMap as object) ?? {}),
    });
    const changes = {
      ...diff(named(before), named(data)),
      ...(input.secret !== undefined && { secret: { from: null, to: "changed" } }),
    };
    if (Object.keys(changes).length)
      await recordChange(
        tx,
        workspaceId,
        by.actor,
        "settings",
        { type: "sign_in", id: workspaceId, label: "Company sign-in" },
        changes,
      );
  });
  if (!input.enabled)
    await systemDb().session.deleteMany({ where: { onlyWorkspaceId: workspaceId, method: { not: "PASSWORD" } } });
  // What the company's system said about the earlier settings no longer counts.
  await forgetHealth(workspaceId, "companySignIn");
}

export async function enabledCompany(workspaceId: string): Promise<CompanySignIn | null> {
  const row = await systemDb().companySignIn.findUnique({ where: { workspaceId } });
  return row?.enabled ? row : null;
}

export type CompanyChoice = { workspaceId: string; label: string; method: "OIDC" | "LDAP" };

/**
 * Buttons on the sign-in page. Where strangers can sign up, only the agency named in the address is shown, because
 * a list of all agencies is nobody's business.
 */
export async function companyChoices(agency?: string): Promise<CompanyChoice[]> {
  if (settings().PUBLIC_SIGN_UP && !agency) return [];
  const rows = await systemDb().companySignIn.findMany({
    where: { enabled: true, workspace: agency ? { slug: agency } : undefined },
    orderBy: { label: "asc" },
    take: 20,
  });
  return rows.map((row) => ({ workspaceId: row.workspaceId, label: row.label, method: row.method as CompanyChoice["method"] }));
}
