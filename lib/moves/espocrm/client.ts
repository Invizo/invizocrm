import { outsideFetch, OutsideAddressError } from "@/lib/security/outside";

/**
 * The public API of an EspoCRM installation, as docs.espocrm.com describes it. Only reading: there is no function here
 * that sends anything but GET, so the old installation cannot be changed.
 */
export type OldRecord = Record<string, unknown> & { id: string };
export type EspoAccess = { address: string; key: string };
export type EspoProblemCode = "unreachable" | "key" | "forbidden" | "missing" | "answer" | "busy" | "too_large";
export class EspoError extends Error {
  constructor(
    readonly code: EspoProblemCode,
    message: string,
  ) {
    super(message);
  }
}

export const PAGE = 100;
const MOST_ANSWER = 40_000_000;
const WAIT = 60_000;
const TRIES = 4;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function espo({ address, key }: EspoAccess) {
  async function ask(path: string, mostBytes = MOST_ANSWER): Promise<Response> {
    for (let round = 1; ; round++) {
      let response: Response;
      try {
        response = await outsideFetch(
          `${address}/api/v1/${path}`,
          { headers: { "X-Api-Key": key, accept: "application/json" }, signal: AbortSignal.timeout(WAIT) },
          mostBytes,
        );
      } catch (error) {
        if (error instanceof OutsideAddressError) throw new EspoError("unreachable", error.message);
        if (error instanceof Error && /too large/.test(error.message)) throw new EspoError("too_large", "It is too large.");
        if (round < TRIES) {
          await pause(500 * 2 ** round);
          continue;
        }
        throw new EspoError("unreachable", "EspoCRM does not answer. Check the address and whether it is online.");
      }
      if (response.ok) return response;
      if (response.status === 401) throw new EspoError("key", "EspoCRM does not accept this API key.");
      if (response.status === 403) throw new EspoError("forbidden", "The API user may not read this.");
      if (response.status === 404) throw new EspoError("missing", "It does not exist in EspoCRM.");
      if ((response.status === 429 || response.status >= 500) && round < TRIES) {
        const asked = Number(response.headers.get("retry-after"));
        await pause(asked > 0 && asked <= 60 ? asked * 1000 : 500 * 2 ** round);
        continue;
      }
      throw new EspoError("busy", `EspoCRM answered with an error (${response.status}).`);
    }
  }
  async function json<T>(path: string): Promise<T> {
    const text = await (await ask(path)).text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new EspoError("answer", "This address does not answer like EspoCRM.");
    }
  }
  async function page(path: string, offset: number, size: number, sorted: boolean) {
    const order = sorted ? "&orderBy=createdAt&order=asc" : "";
    const found = await json<{ list?: OldRecord[]; total?: number }>(`${path}?offset=${offset}&maxSize=${size}${order}`);
    if (!Array.isArray(found?.list)) throw new EspoError("answer", "This address does not answer like EspoCRM.");
    // Installations can switch counting off. They then answer -1 or -2.
    return { list: found.list, total: typeof found.total === "number" && found.total >= 0 ? found.total : null };
  }
  const part = encodeURIComponent;
  return {
    list: (type: string, offset = 0, size = PAGE) => page(part(type), offset, size, true),
    read: (type: string, id: string) => json<OldRecord>(`${part(type)}/${part(id)}`),
    async related(type: string, id: string, link: string): Promise<OldRecord[]> {
      const all: OldRecord[] = [];
      for (;;) {
        const { list } = await page(`${part(type)}/${part(id)}/${part(link)}`, all.length, PAGE, false);
        all.push(...list);
        if (list.length < PAGE || all.length >= 10_000) return all;
      }
    },
    /** Older versions ignore the key and send everything. */
    async fieldsOf(type: string): Promise<Record<string, { type?: string }>> {
      const found = await json<Record<string, unknown>>(`Metadata?key=${part(`entityDefs.${type}.fields`)}`);
      const all = found?.entityDefs as Record<string, { fields?: object }> | undefined;
      return ((all ? all[type]?.fields : found) ?? {}) as Record<string, { type?: string }>;
    },
    file: async (id: string, mostBytes: number): Promise<Uint8Array> =>
      new Uint8Array(await (await ask(`Attachment/file/${part(id)}`, mostBytes)).arrayBuffer()),
  };
}
export type Espo = ReturnType<typeof espo>;

/** Runs a few at a time and keeps the order. */
export async function few<In, Out>(list: In[], work: (entry: In) => Promise<Out>, atOnce = 5): Promise<Out[]> {
  const done: Out[] = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(atOnce, list.length) }, async () => {
      for (let index = next++; index < list.length; index = next++) done[index] = await work(list[index]);
    }),
  );
  return done;
}
