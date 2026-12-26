import { z, ZodError } from "zod";
import { readContext, type CrmContext } from "@/lib/access/context";
import { readJson } from "@/lib/http/body";
import { ApiError, invalid } from "@/lib/http/errors";
import { settings } from "@/lib/settings/env";

export { ApiError, conflict, forbidden, invalid, notFound } from "@/lib/http/errors";

export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json({ error: { code: error.code, message: error.message, ...error.details } }, { status: error.status });
  }
  if (error instanceof ZodError) {
    const fields = Object.fromEntries(error.issues.map((issue) => [issue.path.join("."), issue.message]));
    return Response.json({ error: { code: "invalid", message: "Check the marked fields.", fields } }, { status: 422 });
  }
  console.error(error);
  return Response.json(
    { error: { code: "failed", message: "This did not work. Nothing was changed. Try again." } },
    { status: 500 },
  );
}

/** Cookies are sent by the browser on their own, so a change must come from a page of this app. */
export function assertSameOrigin(request: Request): void {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const origin = request.headers.get("origin");
  const allowed = new URL(settings().APP_URL).origin;
  if (origin !== allowed && request.headers.get("sec-fetch-site") !== "same-origin") {
    throw new ApiError(403, "wrong_origin", "This request did not come from InvizoCRM.");
  }
}

type RouteContext<P> = { params: Promise<P> };
export type SignedInHandler<P> = (input: { request: Request; context: CrmContext; params: P }) => Promise<Response | unknown>;

/** A signed-in address: checks origin and sign-in, turns results into JSON and errors into readable answers. */
export function api<P = Record<string, never>>(handler: SignedInHandler<P>) {
  return async (request: Request, route: RouteContext<P>): Promise<Response> => {
    try {
      assertSameOrigin(request);
      const result = await readContext();
      if (result.state !== "ok") throw new ApiError(401, result.state, "Sign in to continue.");
      return toResponse(await handler({ request, context: result.context, params: await route.params }));
    } catch (error) {
      return errorResponse(error);
    }
  };
}

/** An address without sign-in, for example invitations. */
export function openApi<P = Record<string, never>>(
  handler: (input: { request: Request; params: P }) => Promise<Response | unknown>,
) {
  return async (request: Request, route: RouteContext<P>): Promise<Response> => {
    try {
      assertSameOrigin(request);
      return toResponse(await handler({ request, params: await route.params }));
    } catch (error) {
      return errorResponse(error);
    }
  };
}

/** Null is an answer of its own: there is nothing to show. */
const toResponse = (result: unknown): Response =>
  result instanceof Response ? result : Response.json(result === undefined ? { ok: true } : result);

export async function readBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid("The request could not be read.");
  }
  return schema.parse(body);
}
