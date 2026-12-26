import type { OutField } from "@/lib/listings/outgoing-shape";
import type { OutHome } from "@/lib/listings/outgoing-write";

/** What the agency types in to connect. The names are the adapter's own. */
export type PortalDetail = { name: string; label: string; secret?: boolean; hint?: string };
export type Details = Record<string, string>;

/** What the portal says it shows. */
export type Shown = { ref: string; price: string | null; url: string | null };

export type PortalClient = {
  /** Puts the home there or replaces it. Doing it twice gives the same result. */
  send(ref: string, body: Record<string, unknown>): Promise<{ url: string | null }>;
  /** Fine when the home is not there any more. */
  withdraw(ref: string): Promise<void>;
  /** Everything the portal shows for this agency, not only what came from here. */
  list(): Promise<Shown[]>;
};

export type PortalAdapter = {
  key: string;
  name: string;
  /** Two-letter codes. The adapters of the agency's own country are listed first. */
  countries: string[];
  /** The portal has taken InvizoCRM as software. Only the owner of the project can set this, after a written yes. */
  accepted: boolean;
  details: PortalDetail[];
  /** Fields without which the portal refuses a home. */
  required(home: OutHome, country: string): OutField[];
  /** Only what the portal defines. It gets public facts and nothing else, so it cannot pass on more. */
  write(home: OutHome): Record<string, unknown>;
  connect(details: Details, fetcher: typeof fetch): PortalClient;
};

/**
 * sign_in: the portal does not know the agency any more, so nothing works until an admin acts.
 * down: no answer, or it asked to wait. refused: it read the home and does not want it like this.
 */
export class PortalError extends Error {
  constructor(
    readonly kind: "sign_in" | "down" | "refused",
    message: string = kind,
    readonly waitSeconds?: number,
  ) {
    super(message);
  }
}

/** One request with the answers every portal has in common. */
export async function ask(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit & { json?: unknown } = {},
  fine: number[] = [],
): Promise<unknown> {
  const { json, ...rest } = init;
  let answer: Response;
  try {
    answer = await fetcher(url, {
      ...rest,
      headers: { accept: "application/json", ...(json !== undefined && { "content-type": "application/json" }), ...rest.headers },
      ...(json !== undefined && { body: JSON.stringify(json) }),
    });
  } catch {
    throw new PortalError("down");
  }
  const text = await answer.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (answer.ok || fine.includes(answer.status)) return body;
  if (answer.status === 401 || answer.status === 403) throw new PortalError("sign_in");
  if (answer.status === 429 || answer.status >= 500)
    throw new PortalError("down", undefined, Number(answer.headers.get("retry-after")) || undefined);
  const said = (body as { message?: unknown } | null)?.message;
  throw new PortalError("refused", typeof said === "string" ? said.slice(0, 300) : "");
}
