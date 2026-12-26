import { randomBytes } from "node:crypto";
import { getObject, putObject } from "@/lib/files/storage";
import { isVisitorLanguage, type Locale } from "@/lib/i18n/locales";
import { MAX_PUBLIC_JSON_BYTES, readForm, readJson } from "@/lib/http/body";

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const MAX_POST_BYTES = MAX_ATTACHMENT_BYTES + 64 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export type IncomingFile = { name: string; bytes: Uint8Array };
export type StoredFile = { key: string; name: string; type: string; size: number };
export type Storage = {
  put: (key: string, bytes: Uint8Array, type: string) => Promise<void>;
  get: (key: string) => Promise<Uint8Array | null>;
};

// The type comes from the file's first bytes; the name and declared type are not trusted.
export function sniffImage(b: Uint8Array) {
  const at = (offset: number, text: string) => [...text].every((c, i) => b[offset + i] === c.charCodeAt(0));
  if (at(0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  return null;
}

export type FileCheck = { ok: true; type: string; name: string } | { ok: false; reason: string };

export function checkFile(file: IncomingFile): FileCheck {
  if (file.bytes.length > MAX_ATTACHMENT_BYTES) return { ok: false, reason: "Images can be up to 4 MB." };
  const type = sniffImage(file.bytes);
  if (!type) return { ok: false, reason: "Only PNG, JPEG, GIF or WebP images can be attached." };
  const base = file.name.split(/[\\/]/).pop() ?? "";
  const name =
    base
      .replace(/[\u0000-\u001f\u007f"<>]/g, "")
      .trim()
      .slice(0, 100) || "screenshot";
  return { ok: true, type, name };
}

export function filesOf(attachments: unknown): StoredFile[] {
  const files = (attachments as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) return [];
  return files.filter(
    (f): f is StoredFile =>
      typeof f?.key === "string" && typeof f.name === "string" && typeof f.size === "number" && TYPES.includes(f.type),
  );
}

export const newObjectKey = (workspaceId: string, websiteId: number) =>
  `support/${workspaceId}/${websiteId}/${randomBytes(18).toString("base64url")}`;

/** Pictures of conversations are private: they are only served through a route that checks who asks. */
export const chatStorage: Storage = {
  put: (key, bytes, type) => putObject("PRIVATE", key, bytes, type),
  get: (key) => getObject("PRIVATE", key),
};

/** Checks one picture of a conversation and stores it, or says why it was not kept. */
export async function keepImage(
  tenant: { workspaceId: string; websiteId: number },
  file: IncomingFile,
  storage: Storage = chatStorage,
): Promise<{ kept: StoredFile } | { reason: string }> {
  const check = checkFile(file);
  if (!check.ok) return { reason: check.reason };
  const key = newObjectKey(tenant.workspaceId, tenant.websiteId);
  try {
    await storage.put(key, file.bytes, check.type);
  } catch (error) {
    console.error("[support] a picture was not stored", error);
    return { reason: "The image could not be uploaded. Try again." };
  }
  return { kept: { key, name: check.name, type: check.type, size: file.bytes.length } };
}

/** A reply from the inbox: JSON, or a form with the same JSON in `reply` beside one picture. Null means invalid or too large. */
export async function readReplyPost(request: Request): Promise<{ reply: unknown; file?: IncomingFile } | null> {
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data"))
    return { reply: await readJson(request).catch(() => null) };
  const length = Number(request.headers.get("content-length"));
  if (!length || length > MAX_POST_BYTES) return null;
  const form = await readForm(request, MAX_POST_BYTES).catch(() => null);
  const part = form?.get("file");
  if (!form || !(part instanceof File)) return null;
  try {
    return {
      reply: JSON.parse(String(form.get("reply") ?? "null")),
      file: { name: part.name, bytes: new Uint8Array(await part.arrayBuffer()) },
    };
  } catch {
    return null;
  }
}

export type ChatPost = { message: string; ticketId?: string | null; file?: IncomingFile; path?: string; lang?: Locale };

/** Reads a JSON or multipart chat post. Null means invalid or too large. */
export async function readChatPost(request: Request): Promise<ChatPost | null> {
  const multipart = request.headers.get("content-type")?.startsWith("multipart/form-data") ?? false;
  let message: unknown;
  let ticketId: unknown;
  let path: unknown;
  let lang: unknown;
  let file: IncomingFile | undefined;
  if (multipart) {
    // formData() buffers everything, so an unsized or oversized body is refused first.
    const length = Number(request.headers.get("content-length"));
    if (!length || length > MAX_POST_BYTES) return null;
    const form = await readForm(request, MAX_POST_BYTES).catch(() => null);
    if (!form) return null;
    message = form.get("message") ?? "";
    ticketId = form.get("ticketId");
    path = form.get("path");
    lang = form.get("lang");
    const part = form.get("file");
    if (part instanceof File) file = { name: part.name, bytes: new Uint8Array(await part.arrayBuffer()) };
  } else {
    const body = (await readJson(request, MAX_PUBLIC_JSON_BYTES).catch(() => null)) as {
      message?: unknown;
      ticketId?: unknown;
      path?: unknown;
      lang?: unknown;
    } | null;
    message = body?.message;
    ticketId = body?.ticketId;
    path = body?.path;
    lang = body?.lang;
  }
  if (typeof message !== "string" || message.length > 5000) return null;
  if (ticketId != null && (typeof ticketId !== "string" || ticketId.length > 60)) return null;
  // Where the visitor is, for flows that start on a page. Anything odd is simply no path.
  const at = typeof path === "string" && path.startsWith("/") && path.length <= 500 ? path : undefined;
  return {
    message,
    ticketId: ticketId ?? null,
    ...(at ? { path: at } : {}),
    ...(isVisitorLanguage(lang) ? { lang } : {}),
    ...(file ? { file } : {}),
  };
}
