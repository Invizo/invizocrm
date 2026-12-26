/**
 * The addresses under /api/v1. In this order: who calls, how often, what the key may use, and then the work. Every
 * request is written down with its key, and nothing about the workspace is said before the key is known.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { REQUEST_KEY_HEADER } from "@/lib/api/choices";
import { callerOfApiKey, noteApiCall, overApiLimit, type ApiCaller, type ApiRefusal } from "@/lib/api/keys";
import { resourceOf, type Resource } from "@/lib/api/resources";
import { workspaceDb } from "@/lib/db";
import { errorResponse } from "@/lib/http/api";
import { capped, MAX_JSON_BYTES } from "@/lib/http/body";
import { ApiError, forbidden, invalid } from "@/lib/http/errors";

const REFUSALS: Record<ApiRefusal, { code: string; message: string }> = {
  unknown: { code: "key_unknown", message: "This key is not known here." },
  revoked: { code: "key_withdrawn", message: "This key was withdrawn." },
  expired: { code: "key_expired", message: "This key has passed its end date." },
  owner_left: {
    code: "key_owner_left",
    message: "The person who made this key is no longer an admin of the workspace. An admin has to make a new key.",
  },
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
const failed = (status: number, code: string, message: string, headers?: Record<string, string>, more?: object) =>
  json(status, { error: { code, message, ...more } }, headers);

export type Answer = { status: number; body: unknown };
type Work = (input: { caller: ApiCaller; resource: Resource; body: unknown; url: URL }) => Promise<Answer>;

/** A JSON body, or nothing for a request without one. */
async function bodyOf(request: Request): Promise<{ value: unknown; text: string }> {
  if (request.method === "GET" || request.method === "DELETE") return { value: undefined, text: "" };
  const text = await capped(request, MAX_JSON_BYTES).text();
  try {
    return { value: text ? JSON.parse(text) : {}, text };
  } catch {
    throw invalid("The request could not be read. Send JSON.");
  }
}

/**
 * The same answer for a repeated request. The first request with a key writes a row before it works, so a second one
 * that arrives meanwhile is told to wait, and one that arrives later gets what the first one got.
 */
async function once(
  caller: ApiCaller,
  request: Request,
  text: string,
  work: () => Promise<Answer>,
): Promise<Answer & { repeat?: true }> {
  const requestKey = request.headers.get(REQUEST_KEY_HEADER)?.trim();
  if (!requestKey || request.method !== "POST") return work();
  if (requestKey.length > 100) throw invalid(`${REQUEST_KEY_HEADER} is at most 100 characters.`);
  const db = workspaceDb(caller.key.workspaceId);
  const where = { keyId_requestKey: { keyId: caller.key.id, requestKey } };
  const fingerprint = createHash("sha256")
    .update(`${request.method} ${new URL(request.url).pathname}\n${text}`)
    .digest("hex");
  const mine = await db.apiRequestKey
    .create({ data: { workspaceId: caller.key.workspaceId, keyId: caller.key.id, requestKey, fingerprint } })
    .catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code === "P2002") return null;
      throw error;
    });
  if (!mine) {
    const first = await db.apiRequestKey.findUnique({ where });
    if (first && first.fingerprint !== fingerprint)
      throw new ApiError(422, "request_key_reused", `This ${REQUEST_KEY_HEADER} was used for another request.`);
    if (!first?.status)
      throw new ApiError(409, "request_in_progress", "The first request with this key is still running. Try again.");
    return { status: first.status, body: first.answer, repeat: true };
  }
  try {
    const answer = await work();
    await db.apiRequestKey.update({ where, data: { status: answer.status, answer: answer.body as Prisma.InputJsonValue } });
    return answer;
  } catch (error) {
    // Nothing was made, so the same key may be used for the corrected request.
    await db.apiRequestKey.delete({ where }).catch(() => undefined);
    throw error;
  }
}

/** One request to the API, from the key to the answer. */
export async function serve(request: Request, name: string, work: Work): Promise<Response> {
  const [, token] = /^Bearer +(\S+)$/i.exec((request.headers.get("authorization") ?? "").trim()) ?? [];
  if (!token)
    return failed(401, "no_key", "Send the key in the Authorization header, as: Bearer and the key.", {
      "WWW-Authenticate": "Bearer",
    });
  const caller = await callerOfApiKey(token);
  if ("refused" in caller) {
    const { code, message } = REFUSALS[caller.refused];
    return failed(401, code, message, { "WWW-Authenticate": "Bearer" });
  }
  const noted = async (response: Response) => {
    await noteApiCall(caller.key, { method: request.method, route: name, status: response.status });
    return response;
  };
  const wait = await overApiLimit(caller.key);
  if (wait !== null)
    return noted(
      failed(
        429,
        "too_many_requests",
        `Too many requests. Try again in ${wait} ${wait === 1 ? "second" : "seconds"}.`,
        { "Retry-After": String(wait) },
        { retryAfterSeconds: wait },
      ),
    );
  try {
    const resource = resourceOf(name);
    if (!caller.key.types.includes(resource.type)) throw forbidden(`This key may not use ${resource.name}.`);
    if (request.method !== "GET" && !caller.key.mayWrite) throw forbidden("This key may only read.");
    const { value, text } = await bodyOf(request);
    const answer = await once(caller, request, text, () => work({ caller, resource, body: value, url: new URL(request.url) }));
    return noted(json(answer.status, answer.body, answer.repeat ? { "Idempotent-Replayed": "true" } : {}));
  } catch (error) {
    return noted(errorResponse(error));
  }
}

/** Who a key is and what it may use: the first thing a new tool asks. */
export async function whoAmI(request: Request): Promise<Response> {
  const [, token] = /^Bearer +(\S+)$/i.exec((request.headers.get("authorization") ?? "").trim()) ?? [];
  if (!token)
    return failed(401, "no_key", "Send the key in the Authorization header, as: Bearer and the key.", {
      "WWW-Authenticate": "Bearer",
    });
  const caller = await callerOfApiKey(token);
  if ("refused" in caller) {
    const { code, message } = REFUSALS[caller.refused];
    return failed(401, code, message, { "WWW-Authenticate": "Bearer" });
  }
  const response = json(200, {
    workspace: caller.by.workspace.name,
    key: caller.key.name,
    types: caller.key.types,
    mayWrite: caller.key.mayWrite,
  });
  await noteApiCall(caller.key, { method: "GET", route: "key", status: 200 });
  return response;
}
