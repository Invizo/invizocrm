import { noteRefused, noteWorked } from "@/lib/integrations/health";
import { connect as netConnect } from "node:net";
import type { CompanySignIn } from "@prisma/client";
import { AndFilter, Client, EqualityFilter, FilterParser, InvalidCredentialsError, type Entry } from "ldapts";
import type { Identity } from "@/lib/auth/company/arrive";
import { ldapConfig, secretOf, type LdapConfig } from "@/lib/auth/company/config";
import { ApiError } from "@/lib/http/errors";
import { assertOutside, outsideLookup } from "@/lib/security/outside";

const TIMEOUT = 8_000;
const first = (value: Entry[string] | undefined): string | null => {
  const one = Array.isArray(value) ? value[0] : value;
  return one === undefined ? null : one.toString();
};

/** Says what is wrong in words an admin can act on. People who sign in only learn that it did not work. */
export class DirectoryError extends ApiError {
  constructor(message: string, detail: "unreachable" | "certificate" | "account" | "search") {
    super(503, `directory_${detail}`, message);
  }
}

function explain(error: unknown): DirectoryError {
  if (error instanceof DirectoryError) return error;
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : String(error);
  if (typeof code === "string" && /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO|ERR_TLS|ERR_SSL/.test(code))
    return new DirectoryError(`The directory's certificate was refused: ${message}`, "certificate");
  if (error instanceof InvalidCredentialsError)
    return new DirectoryError("The directory refused the account that InvizoCRM uses to search.", "account");
  if (typeof code === "number") return new DirectoryError(`The directory refused the search: ${message}`, "search");
  return new DirectoryError("The directory cannot be reached.", "unreachable");
}

/** An encrypted connection. Nothing is sent before the certificate was checked. */
async function open(config: LdapConfig): Promise<Client> {
  const url = new URL(config.url);
  assertOutside(url.hostname);
  const tls = {
    servername: url.hostname.replace(/^\[|\]$/g, ""),
    lookup: outsideLookup,
    minVersion: "TLSv1.2" as const,
    ...(config.certificate && { ca: [config.certificate] }),
  };
  const client = new Client({
    url: config.url,
    timeout: TIMEOUT,
    connectTimeout: TIMEOUT,
    ...(url.protocol === "ldaps:"
      ? { tlsOptions: tls }
      : {
          createConnection: ((port: number, host: string) =>
            netConnect({ port, host, lookup: outsideLookup })) as typeof netConnect,
        }),
  });
  if (url.protocol === "ldap:") await client.startTLS(tls);
  return client;
}

async function find(client: Client, config: LdapConfig, secret: string, username: string | null): Promise<Entry[]> {
  if (config.bindDn) await client.bind(config.bindDn, secret);
  const wanted = [
    ...(config.filter ? [FilterParser.parseString(config.filter)] : []),
    ...(username === null ? [] : [new EqualityFilter({ attribute: config.userAttribute, value: username })]),
  ];
  const { searchEntries } = await client.search(config.baseDn, {
    scope: "sub",
    filter: wanted.length === 1 ? wanted[0] : wanted.length ? new AndFilter({ filters: wanted }) : "(objectClass=*)",
    attributes: [config.emailAttribute, config.nameAttribute, config.groupAttribute],
    sizeLimit: username === null ? 1 : 2,
    timeLimit: 5,
  });
  return searchEntries;
}

/** Name or password is wrong. The email, when the name was found, is for the sign-in log only. */
export type Refused = { refused: true; email: string | null };
const refused = (email: string | null = null): Refused => ({ refused: true, email });

export async function askDirectory(company: CompanySignIn, username: string, password: string): Promise<Identity | Refused> {
  // Directories accept an empty password as "anonymous", which would let anybody in as anybody.
  if (!username.trim() || !password) return refused();
  const config = ldapConfig.parse(company.config);
  let client: Client | undefined;
  try {
    client = await open(config);
    const found = await find(client, config, secretOf(company), username.trim());
    await noteWorked(company.workspaceId, "companySignIn");
    if (found.length !== 1) return refused();
    const [entry] = found;
    try {
      await client.bind(entry.dn, password);
    } catch (error) {
      if (error instanceof InvalidCredentialsError) return refused(first(entry[config.emailAttribute]));
      throw error;
    }
    const groups = entry[config.groupAttribute] ?? [];
    return {
      subject: entry.dn.toLowerCase(),
      email: first(entry[config.emailAttribute]),
      emailVerified: true,
      name: first(entry[config.nameAttribute]) ?? "",
      // "cn=sales,ou=groups,dc=example" also answers to its short name "sales".
      groups: (Array.isArray(groups) ? groups : [groups])
        .flatMap((group) => [group.toString(), /^cn=([^,]+)/i.exec(group.toString())?.[1] ?? ""])
        .filter(Boolean),
    };
  } catch (error) {
    const told = explain(error);
    // The Integrations page says that the saved search account needs a look.
    if (told.code === "directory_account") await noteRefused(company.workspaceId, "companySignIn");
    throw told;
  } finally {
    await client?.unbind().catch(() => undefined);
  }
}

/** For the "Test connection" button: connects, signs in with the search account and looks for one person. */
export async function testDirectory(company: CompanySignIn): Promise<void> {
  const config = ldapConfig.parse(company.config);
  let client: Client | undefined;
  try {
    client = await open(config);
    if ((await find(client, config, secretOf(company), null)).length === 0)
      throw new DirectoryError("Connected, but nobody was found there with this filter.", "search");
  } catch (error) {
    // More people than asked for is a good sign here.
    if ((error as { code?: unknown }).code !== 4) throw explain(error);
  } finally {
    await client?.unbind().catch(() => undefined);
  }
}
