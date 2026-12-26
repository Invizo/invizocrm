import type { QueueStaffMail } from "@/lib/outbox/queue";
import { assertSafeOutboundUrl, OutboundUrlError, type LookupFn } from "@/lib/security/outbound-url";
import { OutsideAddressError, publicFetch } from "@/lib/security/outside";

export const SEND_TIMEOUT_MS = 10_000;

export type DeliverDeps = { fetch: typeof fetch; lookup?: LookupFn; sendEmail: QueueStaffMail; now: () => Date };

export const defaultDeliverDeps: DeliverDeps = {
  fetch: publicFetch as typeof fetch,
  sendEmail: async (mail, workspaceId) => (await import("@/lib/outbox/queue")).queueStaffMail("notice")(mail, workspaceId),
  now: () => new Date(),
};

export type SendOutcome =
  | { ok: true; statusCode: number | null }
  | { ok: false; statusCode: number | null; error: string; permanent: boolean; blocked: boolean };

/** Asking again does not help after these. */
export const isPermanentStatus = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429;

/** One POST to an address outside: checked before each send, and redirects are not followed. */
export async function postJson(
  url: string,
  body: string,
  headers: Record<string, string>,
  deps: DeliverDeps,
): Promise<SendOutcome> {
  try {
    await assertSafeOutboundUrl(url, { lookup: deps.lookup });
    const response = await deps.fetch(url, {
      method: "POST",
      body,
      redirect: "manual",
      headers: { "content-type": "application/json", ...headers },
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (response.ok) return { ok: true, statusCode: response.status };
    const redirect = response.status >= 300 && response.status < 400;
    return {
      ok: false,
      statusCode: response.status,
      error: `HTTP ${response.status}`,
      permanent: redirect || isPermanentStatus(response.status),
      blocked: false,
    };
  } catch (error) {
    if (error instanceof OutsideAddressError)
      return { ok: false, statusCode: null, error: error.message, permanent: true, blocked: true };
    if (error instanceof OutboundUrlError)
      return { ok: false, statusCode: null, error: error.message, permanent: error.code !== "unresolvable", blocked: true };
    const late = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      statusCode: null,
      error: late ? "No answer within 10 seconds." : "The address could not be reached.",
      permanent: false,
      blocked: false,
    };
  }
}
