import { createHash } from "node:crypto";
import type { ListingSource } from "@prisma/client";
import SftpClient from "ssh2-sftp-client";
import { MOST_FEED_BYTES, MOST_HOMES, openFile, type FeedFile } from "@/lib/listings/read";
import { FeedError, type PhotoRef, type Raw } from "@/lib/listings/shape";
import { OutsideAddressError, outsideFetch, publicFetch, resolveOutside } from "@/lib/security/outside";

const SLOW = 5 * 60_000;
const PAGE = 200;
const MOST_PHOTO = 25_000_000;
const FEED_NAME = /\.(blm|xml|json|csv|txt|tsv|zip)$/i;

export type Access = Pick<ListingSource, "id" | "kind" | "address" | "userName" | "hostKey"> & { secret: string | null };

const failure = (status: number) =>
  new FeedError(status === 401 || status === 403 ? "access" : status === 404 ? "not_found" : "unreachable", String(status));

const reasonOf = (error: unknown): FeedError => {
  if (error instanceof FeedError) return error;
  if (error instanceof OutsideAddressError) return new FeedError("address");
  const text = error instanceof Error ? error.message : "";
  return new FeedError(/too large/i.test(text) ? "too_large" : "unreachable");
};

function signIn(source: Access): Record<string, string> {
  if (!source.secret) return {};
  const basic = () => `Basic ${Buffer.from(`${source.userName}:${source.secret}`).toString("base64")}`;
  return { authorization: source.userName ? basic() : `Bearer ${source.secret}` };
}

/** Follows a few redirects by hand. The password goes to the address the admin typed and to no other server. */
async function get(source: Access, address: string, accept: string): Promise<Response> {
  let url = new URL(address);
  const home = url.origin;
  for (let hop = 0; hop < 4; hop += 1) {
    if (!["http:", "https:"].includes(url.protocol)) throw new FeedError("address");
    const headers = { accept, ...(url.origin === home && signIn(source)) };
    const answer = await outsideFetch(url, { headers, signal: AbortSignal.timeout(SLOW) }, MOST_FEED_BYTES);
    const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get("location") : null;
    if (!next) {
      if (!answer.ok) throw failure(answer.status);
      return answer;
    }
    url = new URL(next, url);
  }
  throw new FeedError("unreachable", "redirects");
}

export async function fetchFile(source: Access): Promise<FeedFile> {
  try {
    const answer = await get(source, source.address!, "*/*");
    return openFile({
      name: new URL(source.address!).pathname.split("/").pop() || "file",
      bytes: new Uint8Array(await answer.arrayBuffer()),
    });
  } catch (error) {
    throw reasonOf(error);
  }
}

/** All pages of a RESO Web API. A page that fails, or fewer homes than the server counted, stops the run. */
export async function fetchReso(source: Access): Promise<Raw[]> {
  try {
    const first = new URL(source.address!);
    const usual = { $top: String(PAGE), $expand: "Media", $count: "true" };
    for (const [name, value] of Object.entries(usual)) if (!first.searchParams.has(name)) first.searchParams.set(name, value);
    const homes: Raw[] = [];
    let counted: number | null = null;
    let next: string | null = first.toString();
    for (let page = 0; next; page += 1) {
      const answer = await get(source, next, "application/json");
      const body = (await answer.json().catch(() => null)) as Raw | null;
      if (!body || !Array.isArray(body.value)) throw new FeedError(page ? "incomplete" : "unknown_format");
      homes.push(...(body.value as Raw[]));
      counted ??= Number.isInteger(body["@odata.count"]) ? (body["@odata.count"] as number) : null;
      if (homes.length > MOST_HOMES || page > 2000) throw new FeedError("too_large", String(homes.length));
      const link = body["@odata.nextLink"];
      if (typeof link !== "string") break;
      const url: URL = new URL(link, next);
      // The key travels with every page, so the pages have to stay on the server the admin entered.
      if (url.origin !== first.origin || url.toString() === next) throw new FeedError("incomplete", "nextLink");
      next = url.toString();
    }
    if (counted !== null && homes.length < counted) throw new FeedError("incomplete", `${homes.length} of ${counted}`);
    return homes;
  } catch (error) {
    throw reasonOf(error);
  }
}

export type SftpRead = {
  files: FeedFile[];
  /** A photo that lies in the same folder. */
  beside: (name: string) => Promise<Uint8Array | null>;
  hostKey: string;
  /** Up to where files were read, for sources that send only what changed. */
  position: string;
  close: () => Promise<void>;
};

/** Connects to a file server. Its key is remembered at the first time and has to stay the same after that. */
export async function openSftp(source: Access, onlyChanges: boolean, position?: string): Promise<SftpRead> {
  let url: URL;
  try {
    url = new URL(source.address!);
  } catch {
    throw new FeedError("address");
  }
  const client = new SftpClient();
  let hostKey = source.hostKey;
  let changed = false;
  const close = async () => void (await client.end().catch(() => undefined));
  // Errors after the end of the work have no one waiting for them.
  client.on("error", () => undefined);
  try {
    const secret = source.secret ?? "";
    await client.connect({
      host: await resolveOutside(url.hostname),
      port: Number(url.port) || 22,
      username: source.userName ?? "",
      ...(secret.includes("PRIVATE KEY") ? { privateKey: secret } : { password: secret }),
      readyTimeout: 20_000,
      hostVerifier: (key: Buffer) => {
        const print = createHash("sha256").update(key).digest("base64");
        if (hostKey && hostKey !== print) {
          changed = true;
          return false;
        }
        hostKey = print;
        return true;
      },
    });
    const path = decodeURIComponent(url.pathname) || "/";
    const kind = await client.exists(path);
    if (!kind) throw new FeedError("not_found", path);
    const folder = kind === "d" ? path.replace(/\/?$/, "/") : path.slice(0, path.lastIndexOf("/") + 1);
    const list = (await client.list(folder))
      .filter((entry) => entry.type === "-" && (kind === "d" ? FEED_NAME.test(entry.name) : folder + entry.name === path))
      .map((entry) => ({ ...entry, mark: `${String(entry.modifyTime).padStart(16, "0")} ${entry.name}` }))
      .sort((a, b) => a.mark.localeCompare(b.mark));
    if (!list.length) throw new FeedError("no_file", folder);
    const wanted = onlyChanges ? list.filter((entry) => !position || entry.mark > position).slice(0, 50) : list.slice(-1);
    const files: FeedFile[] = [];
    const beside = async (name: string) => {
      // Only names, no paths: a file must not lead us into other folders of the server.
      const plain = name.split(/[\\/]/).pop()!;
      const found = await client.stat(folder + plain).catch(() => null);
      if (!found || found.size > MOST_PHOTO) return null;
      return new Uint8Array((await client.get(folder + plain)) as Buffer);
    };
    for (const entry of wanted) {
      if (entry.size > MOST_FEED_BYTES * 5) throw new FeedError("too_large", entry.name);
      const opened = openFile({ name: entry.name, bytes: new Uint8Array((await client.get(folder + entry.name)) as Buffer) });
      files.push({ ...opened, beside: async (name) => (await opened.beside?.(name)) ?? (await beside(name)) });
    }
    return { files, beside, hostKey: hostKey!, position: wanted.at(-1)?.mark ?? position ?? "", close };
  } catch (error) {
    await close();
    if (changed) throw new FeedError("host_changed");
    const text = error instanceof Error ? error.message : "";
    if (/authentication|permission denied/i.test(text)) throw new FeedError("access");
    throw reasonOf(error);
  }
}

/** The bytes of a photo from the web. Addresses come from the file, so only the source's own server may be a private one. */
export async function fetchPhoto(source: Pick<Access, "address" | "kind">, ref: PhotoRef): Promise<Uint8Array | null> {
  let url: URL;
  let home: string | null = null;
  try {
    url = new URL(ref.url!);
    home = source.address && source.kind !== "sftp" ? new URL(source.address).host : null;
  } catch {
    return null;
  }
  for (let hop = 0; hop < 4; hop += 1) {
    if (!["http:", "https:"].includes(url.protocol)) return null;
    const load = url.host === home ? outsideFetch : publicFetch;
    const answer = await load(url, { signal: AbortSignal.timeout(60_000) }, MOST_PHOTO);
    const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get("location") : null;
    if (!next) return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : null;
    url = new URL(next, url);
  }
  return null;
}
