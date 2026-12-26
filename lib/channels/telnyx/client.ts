/** One request to Telnyx. The address is fixed, redirects are not followed, and the key never reaches a log or an error. */
import { problemFrom, type TelnyxError } from "@/lib/channels/telnyx/problems";
import type { Problem } from "@/lib/channels/types";

export const TELNYX_ADDRESS = "https://api.telnyx.com/v2";
const WAIT_MS = 15_000;

export type TelnyxAccess = { apiKey: string; fetch?: typeof fetch };
export type Result<T> = { ok: true; value: T } | { ok: false; problem: Problem };

type Options = { method?: "GET" | "POST" | "PATCH"; body?: unknown; query?: Record<string, string>; onceKey?: string };

export async function askTelnyx(access: TelnyxAccess, path: string, options: Options = {}): Promise<Result<unknown>> {
  const url = `${TELNYX_ADDRESS}${path}${options.query ? `?${new URLSearchParams(options.query)}` : ""}`;
  let response: Response;
  let raw: string;
  try {
    response = await (access.fetch ?? fetch)(url, {
      method: options.method ?? "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.apiKey}`,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...(options.onceKey ? { "idempotency-key": options.onceKey } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: "error",
      signal: AbortSignal.timeout(WAIT_MS),
    });
    raw = await response.text();
  } catch {
    return { ok: false, problem: { kind: "busy", code: null, text: "Telnyx could not be reached" } };
  }
  let answer: unknown;
  try {
    answer = JSON.parse(raw);
  } catch {
    answer = null;
  }
  if (response.ok && answer !== null) return { ok: true, value: answer };
  if (response.ok) return { ok: false, problem: { kind: "busy", code: null, text: "Telnyx sent an answer that cannot be read" } };
  const first = (answer as { errors?: TelnyxError[] } | null)?.errors?.[0];
  return { ok: false, problem: problemFrom(first, response.status, response.headers.get("retry-after")) };
}

/** Every page of a list. `complete` is false when there were more pages than allowed, so the caller can say so. */
export async function listTelnyx(
  access: TelnyxAccess,
  path: string,
  query: Record<string, string> = {},
  maxPages = 40,
): Promise<Result<{ items: unknown[]; complete: boolean }>> {
  const items: unknown[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const asked = await askTelnyx(access, path, { query: { ...query, "page[number]": String(page), "page[size]": "100" } });
    if (!asked.ok) return asked;
    const { data, meta } = asked.value as { data?: unknown[]; meta?: { total_pages?: number } };
    items.push(...(Array.isArray(data) ? data : []));
    if (page >= (meta?.total_pages ?? 1)) return { ok: true, value: { items, complete: true } };
  }
  return { ok: true, value: { items, complete: false } };
}
