/** Stands in for Telnyx in tests: answers like its documentation says, signs its webhooks, and loses them when nobody listens. */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { TELNYX_ADDRESS } from "@/lib/channels/telnyx/client";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER } from "@/lib/channels/telnyx/signature";

export type Asked = { method: string; path: string; query: URLSearchParams; headers: Headers; body: Record<string, unknown> };
type Answer = { status?: number; body: unknown; headers?: Record<string, string> };

export const telnyxError = (status: number, code: string, title: string, detail = "", headers = {}): Answer => ({
  status,
  body: { errors: [{ code, title, detail }] },
  headers,
});

export function fakeTelnyx(apiKey = "KEY-test") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const asked: Asked[] = [];
  const planned: (Answer | "down")[] = [];
  const lists: Record<string, unknown[]> = {};
  const sentOnce = new Map<string, string>();
  const missed: { status: "failed"; started_at: string; webhook: unknown }[] = [];

  const answer = (request: Asked): Answer => {
    if (request.headers.get("authorization") !== `Bearer ${apiKey}`) return telnyxError(401, "10009", "Authentication failed");
    const { method, path, query } = request;
    if (method === "POST" && path.startsWith("/messages")) {
      const once = request.headers.get("idempotency-key") ?? randomUUID();
      const id = sentOnce.get(once) ?? randomUUID();
      sentOnce.set(once, id);
      return { body: { data: { record_type: "message", direction: "outbound", id, to: [{ status: "queued" }] } } };
    }
    if (path.startsWith("/messaging_profiles"))
      return { body: { data: { ...request.body, id: "profile-1", v1_secret: "hidden" } } };
    if (method === "PATCH") return { body: { data: {} } };
    if (path === "/balance") return { body: { data: { record_type: "balance", available_credit: "18.40", currency: "USD" } } };
    const since = query.get("filter[started_at][gte]");
    const all = path === "/webhook_deliveries" ? missed.filter((m) => !since || m.started_at >= since) : (lists[path] ?? []);
    const size = Number(query.get("page[size]"));
    const page = Number(query.get("page[number]"));
    return {
      body: { data: all.slice((page - 1) * size, page * size), meta: { total_pages: Math.max(1, Math.ceil(all.length / size)) } },
    };
  };

  const fakeFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const request: Asked = {
      method: init.method ?? "GET",
      path: url.href.slice(TELNYX_ADDRESS.length).split("?")[0],
      query: url.searchParams,
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : {},
    };
    asked.push(request);
    const next = planned.shift() ?? answer(request);
    if (next === "down") throw new TypeError("fetch failed");
    return new Response(typeof next.body === "string" ? next.body : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: next.headers,
    });
  }) as typeof fetch;

  return {
    access: { apiKey, fetch: fakeFetch },
    publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64"),
    asked,
    lists,
    /** The next answers, in order, instead of the usual ones. */
    plan: (...answers: (Answer | "down")[]) => void planned.push(...answers),
    /** A webhook as it reaches the server. */
    webhook(event: unknown, now = new Date()) {
      const body = JSON.stringify({ data: event, meta: { attempt: 1 } });
      const timestamp = String(Math.floor(now.getTime() / 1000));
      const signature = sign(null, Buffer.from(`${timestamp}|${body}`), privateKey).toString("base64");
      return { body, headers: { [SIGNATURE_HEADER]: signature, [TIMESTAMP_HEADER]: timestamp } };
    },
    /** The server did not answer, so Telnyx has given up on this event. */
    lose: (event: { occurred_at: string }) =>
      void missed.push({ status: "failed", started_at: event.occurred_at, webhook: event }),
  };
}

const event = (event_type: string, payload: Record<string, unknown>, at: string, id: string = randomUUID()) => ({
  record_type: "event",
  id,
  event_type,
  occurred_at: at,
  payload: { record_type: "message", messaging_profile_id: "profile-1", ...payload },
});

export const incomingSms = (text: string, at = "2026-12-25T10:00:00.000Z", more: Record<string, unknown> = {}) =>
  event(
    "message.received",
    {
      id: randomUUID(),
      direction: "inbound",
      type: "SMS",
      text,
      from: { phone_number: "+14155550164", carrier: "T-Mobile", line_type: "Wireless" },
      to: [{ phone_number: "+14155550150", status: "webhook_delivered" }],
      media: [],
      errors: [],
      received_at: at,
      ...more,
    },
    at,
  );

export const incomingWhatsapp = (body: Record<string, unknown>, at = "2026-12-25T10:00:00.000Z", from = "+491713920042") =>
  event(
    "message.received",
    {
      id: randomUUID(),
      direction: "inbound",
      type: "WHATSAPP",
      from: { phone_number: from, carrier: "", line_type: "" },
      to: "+14155550150",
      body: { from, foreign_id: "wamid.1", timestamp: String(Date.parse(at) / 1000), ...body },
      errors: [],
      received_at: at,
    },
    at,
  );

export const deliveryNotice = (
  type: "message.sent" | "message.finalized" | "message.read",
  id: string,
  status: string,
  more: Record<string, unknown> = {},
) =>
  event(
    type,
    { id, direction: "outbound", type: "SMS", to: [{ phone_number: "+14155550164", status }], errors: [], ...more },
    "2026-12-25T10:00:05.000Z",
  );
