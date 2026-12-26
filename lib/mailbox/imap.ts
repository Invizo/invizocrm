import { ImapFlow } from "imapflow";
import { isIP } from "node:net";
import { OutsideAddressError, resolveOutside } from "@/lib/security/outside";

export type ImapServer = {
  host: string;
  port: number;
  /** tls: encrypted from the first byte. starttls: encrypted after a greeting, and refused without it. */
  security: "tls" | "starttls";
  user: string;
  password: string;
  /** Typed in by somebody who is not an admin: servers inside the own network are refused. */
  publicOnly?: boolean;
};
export const MOST_MAIL_BYTES = 25 * 1024 * 1024;

/** Says why a mailbox could not be opened, in words for the person who set it up. */
export class MailboxError extends Error {
  constructor(
    /**
     * `access`: nothing works until somebody signs in again. `busy`: a later try may work. `gone`: the folder or message
     * is not there. `refused`: this one request is not allowed.
     */
    readonly kind: "access" | "busy" | "gone" | "refused",
    message: string,
  ) {
    super(message);
  }
}

export function mailboxProblem(error: unknown, host: string): MailboxError {
  if (error instanceof MailboxError) return error;
  if (error instanceof OutsideAddressError) return new MailboxError("access", error.message);
  const failure = error as Error & { authenticationFailed?: boolean; code?: string; mailboxMissing?: boolean };
  if (failure.authenticationFailed) return new MailboxError("access", "The mail server refused the user name or password.");
  if (failure.mailboxMissing) return new MailboxError("gone", "This folder does not exist in the mailbox.");
  if (failure.code?.startsWith("ERR_TLS") || failure.code?.includes("CERT"))
    return new MailboxError("access", "The mail server's certificate does not fit its name.");
  return new MailboxError("busy", `The mail server ${host} did not answer.`);
}

/** Signs in. The caller signs out again with `closeImap`. */
export async function openImap(server: ImapServer): Promise<ImapFlow> {
  let client: ImapFlow | undefined;
  try {
    const address = await resolveOutside(server.host, server.publicOnly);
    client = new ImapFlow({
      host: address,
      port: server.port,
      secure: server.security === "tls",
      ...(server.security === "starttls" && { doSTARTTLS: true }),
      ...(!isIP(server.host) && { servername: server.host }),
      auth: { user: server.user, pass: server.password },
      logger: false,
      ...{ connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 60_000 },
      clientInfo: { name: "InvizoCRM" },
    });
    // Without a listener a broken connection would end the whole worker.
    client.on("error", () => undefined);
    await client.connect();
    return client;
  } catch (error) {
    client?.close();
    throw mailboxProblem(error, server.host);
  }
}

export const closeImap = (client: ImapFlow) => client.logout().catch(() => client.close());

/** Opens a mailbox, does the work and signs out again. */
export async function withImap<T>(server: ImapServer, work: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = await openImap(server);
  try {
    return await work(client);
  } catch (error) {
    throw mailboxProblem(error, server.host);
  } finally {
    await closeImap(client);
  }
}

/** Work inside one folder. */
export async function inFolder<T>(client: ImapFlow, folder: string, work: () => Promise<T>): Promise<T> {
  const lock = await client.getMailboxLock(folder);
  try {
    return await work();
  } finally {
    lock.release();
  }
}
