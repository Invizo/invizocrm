import { lookup, type LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { assertNotDemo } from "@/lib/demo/closed";
import { isPublicAddress } from "@/lib/security/addresses";
import { settings } from "@/lib/settings/env";

/**
 * Connections to addresses that an admin typed in. Where strangers can sign up, an address inside the server's own
 * network is refused, or a workspace could be used to look around there. The check runs on the address that is really
 * connected to, so a name that changes its answer between check and use gains nothing.
 */
export class OutsideAddressError extends Error {
  constructor() {
    super("This address is not reachable from here.");
  }
}
type Refused = (address: string) => boolean;
const refused: Refused = (address) => settings().PUBLIC_SIGN_UP && !isPublicAddress(address);
const notPublic: Refused = (address) => !isPublicAddress(address);

const lookupThat =
  (refuses: Refused): LookupFunction =>
  (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, found) => {
      const addresses = found as LookupAddress[] | undefined;
      if (error) return callback(error, "");
      if (!addresses?.length || addresses.some((entry) => refuses(entry.address))) return callback(new OutsideAddressError(), "");
      if (options.all) return (callback as unknown as (error: null, found: LookupAddress[]) => void)(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
export const outsideLookup = lookupThat(refused);
/** The same, but an address inside the server's own network is always refused. */
export const publicLookup = lookupThat(notPublic);

/** A literal address skips the lookup, so it is checked before connecting. */
export function assertOutside(hostname: string, refuses: Refused = refused): void {
  const plain = hostname.replace(/^\[|\]$/g, "");
  if (isIP(plain) && refuses(plain)) throw new OutsideAddressError();
}

/** For clients that take no lookup of their own: the checked address to connect to. The name still belongs into the certificate check. */
export function resolveOutside(hostname: string, publicOnly = false): Promise<string> {
  const plain = hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    try {
      assertNotDemo();
      assertOutside(plain, publicOnly ? notPublic : refused);
    } catch (error) {
      return reject(error);
    }
    if (isIP(plain)) return resolve(plain);
    (publicOnly ? publicLookup : outsideLookup)(plain, {}, (error, address) =>
      error ? reject(error) : resolve(address as string),
    );
  });
}

const MOST_BYTES = 2_000_000;
const TIMEOUT = 10_000;

/** fetch for such addresses: no redirects, a time limit and a size limit. */
export const outsideFetch = (input: string | URL | Request, init: RequestInit = {}, mostBytes = MOST_BYTES) =>
  connect(input, init, refused, mostBytes);

/** The same, but an address inside the server's own network is always refused. For addresses any team member can enter. */
export const publicFetch = (input: string | URL | Request, init: RequestInit = {}, mostBytes = MOST_BYTES) =>
  connect(input, init, notPublic, mostBytes);

async function connect(
  input: string | URL | Request,
  init: RequestInit,
  refuses: Refused,
  mostBytes = MOST_BYTES,
): Promise<Response> {
  assertNotDemo();
  const url = new URL(input instanceof Request ? input.url : input);
  assertOutside(url.hostname, refuses);
  const body =
    init.body === undefined || init.body === null ? undefined : Buffer.from(await new Response(init.body).arrayBuffer());
  const headers = Object.fromEntries(new Headers(init.headers));
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        method: init.method ?? "GET",
        headers: { ...headers, ...(body && { "content-length": String(body.length) }) },
        lookup: lookupThat(refuses),
        // A caller that brings its own limit may wait longer, as an AI provider needs.
        ...(init.signal ? { signal: init.signal } : { timeout: TIMEOUT }),
      },
      (response) => {
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (part: Buffer) => {
          size += part.length;
          if (size > mostBytes) request.destroy(new Error("The answer is too large."));
          else parts.push(part);
        });
        response.on("end", () => {
          const status = response.statusCode ?? 502;
          const empty = [204, 205, 304].includes(status);
          const kept = new Headers();
          for (const [name, value] of Object.entries(response.headers))
            for (const one of [value ?? []].flat()) kept.append(name, one);
          resolve(new Response(empty ? null : Buffer.concat(parts), { status, headers: kept }));
        });
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error("No answer in time.")));
    request.on("error", reject);
    request.end(body);
  });
}
