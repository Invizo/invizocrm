import { ApiError } from "@/lib/http/errors";

/** Enough for the longest help article, and far below what would hurt the server. */
export const MAX_JSON_BYTES = 2_000_000;

const tooLarge = () => new ApiError(413, "too_large", "This is too large to send.");

/**
 * The same request with a body that stops at `limit` bytes. json() and formData() hold the whole body in memory, and
 * the length a caller announces need not be true, so the bytes are counted as they arrive.
 */
export function capped(request: Request, limit: number): Request {
  if (Number(request.headers.get("content-length") ?? 0) > limit) throw tooLarge();
  if (!request.body) return request;
  let seen = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > limit) controller.error(tooLarge());
      else controller.enqueue(chunk);
    },
  });
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body.pipeThrough(counter),
    signal: request.signal,
    duplex: "half",
  } as RequestInit);
}

/** For addresses that anyone on the internet can call. */
export const MAX_PUBLIC_JSON_BYTES = 100_000;

export const readJson = async (request: Request, limit = MAX_JSON_BYTES): Promise<unknown> => capped(request, limit).json();

export async function readForm(request: Request, limit: number): Promise<FormData> {
  try {
    return await capped(request, limit).formData();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalid", "The file could not be read. Send it again.");
  }
}

/** The text of a notice from outside, or null when it is longer than allowed. */
export async function readNotice(request: Request, limit: number): Promise<string | null> {
  try {
    return await capped(request, limit).text();
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}
