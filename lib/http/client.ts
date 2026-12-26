/** Calls to this app's own addresses from the browser. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RequestError";
  }
}

type ErrorParts = { code?: string; message?: string; fields?: Record<string, string> } & Record<string, unknown>;
/** The support addresses answer with the message itself and the field it is about. */
type ErrorBody = { error?: ErrorParts | string; code?: string; field?: string | null };

function partsOf(body: ErrorBody | null): ErrorParts {
  if (typeof body?.error !== "string") return body?.error ?? {};
  const { error, code, field, ...rest } = body;
  return { ...rest, code, message: error, ...(field ? { fields: { [field]: error } } : {}) };
}

export async function request<T = unknown>(
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const file = options.body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: options.body === undefined || file ? undefined : { "content-type": "application/json" },
      body: file ? (options.body as Blob) : options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
      cache: "no-store",
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new RequestError(0, "offline", "No connection. Nothing was changed.");
  }
  const data = (await response.json().catch(() => null)) as (T & ErrorBody) | null;
  if (response.ok) return data as T;
  const { code = "failed", message = "This did not work. Nothing was changed. Try again.", fields, ...details } = partsOf(data);
  if (response.status === 401 && code === "signed_out" && typeof window !== "undefined") {
    window.location.assign(`/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }
  throw new RequestError(response.status, code, message, fields, details);
}

export const messageOf = (error: unknown): string =>
  error instanceof RequestError ? error.message : "This did not work. Nothing was changed. Try again.";
