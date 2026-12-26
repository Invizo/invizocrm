export type MailFile = { filename: string; content: string | Uint8Array; contentType: string };
export type Mail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: MailFile[];
};
export type MailFrom = { name: string; email: string };

/**
 * Why an email was not sent.
 *
 * - `key`, `credit`, `sender`: the service refuses everything until an admin does something.
 * - `address`, `message`: this one email can never be sent.
 * - `busy`: nothing was sent, and a later try may work.
 * - `unknown`: the connection broke after the email was handed over, so it may have arrived.
 */
export type MailProblem = "key" | "credit" | "sender" | "address" | "message" | "busy" | "unknown";

export class MailError extends Error {
  constructor(
    readonly kind: MailProblem,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

/** The service stops everything, not only this email. */
export const stopsAll = (kind: MailProblem) => kind === "key" || kind === "credit" || kind === "sender";

export type SentMail = { providerId: string | null };

/** `Name <address>`, with a name that cannot break out of its place. */
export const fromLine = ({ name, email }: MailFrom) => (name ? `"${name.replace(/["\\\r\n]/g, "")}" <${email}>` : email);

export const base64Of = (file: MailFile) => Buffer.from(file.content as Uint8Array).toString("base64");
export const domainOf = (email: string) => email.split("@").pop()!.toLowerCase();

const TIMEOUT = 20_000;

/** One call to a sending service. A connection that never opened is `busy`; the caller says what a lost answer means. */
export async function askService(
  url: string,
  init: { method: "GET" | "POST"; key: string; body?: unknown; headers?: Record<string, string>; fetch?: typeof fetch },
): Promise<{ status: number; body: Record<string, unknown>; retryAfter?: number }> {
  let response: Response;
  try {
    response = await (init.fetch ?? fetch)(url, {
      method: init.method,
      headers: {
        authorization: `Bearer ${init.key}`,
        accept: "application/json",
        "user-agent": "InvizoCRM",
        ...(init.body !== undefined && { "content-type": "application/json" }),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch {
    // Both services accept the same key twice without sending twice, so another try is safe.
    throw new MailError("busy", "The email service did not answer.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const wait = Number(response.headers.get("retry-after"));
  return { status: response.status, body: body && typeof body === "object" ? body : {}, retryAfter: wait > 0 ? wait : undefined };
}
