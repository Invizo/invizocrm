/**
 * What a file is, read from its content. The name and the type the browser claims are never trusted, so a
 * program renamed to photo.jpg is refused.
 */
export type FileKind = "photo" | "document";

export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
export const DOCUMENT_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "text/plain",
] as const;

const text = (bytes: Uint8Array, offset: number, value: string) =>
  bytes.length >= offset + value.length && [...value].every((char, index) => bytes[offset + index] === char.charCodeAt(0));

/** Type of the content, or null when it is not one this product accepts. */
export function sniffType(bytes: Uint8Array): string | null {
  if (text(bytes, 0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (text(bytes, 0, "RIFF") && text(bytes, 8, "WEBP")) return "image/webp";
  if (text(bytes, 4, "ftypavif") || text(bytes, 4, "ftypavis")) return "image/avif";
  if (text(bytes, 0, "%PDF-")) return "application/pdf";
  if (text(bytes, 0, "PK\x03\x04")) return sniffPackage(bytes);
  return looksLikeText(bytes) ? "text/plain" : null;
}

/** Office files are zip packages; the entry names tell which kind. Anything else zipped is refused. */
function sniffPackage(bytes: Uint8Array): string | null {
  const names = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const open = names.slice(30, 120);
  if (open.startsWith("mimetypeapplication/vnd.oasis.opendocument.text")) return "application/vnd.oasis.opendocument.text";
  if (open.startsWith("mimetypeapplication/vnd.oasis.opendocument.spreadsheet")) {
    return "application/vnd.oasis.opendocument.spreadsheet";
  }
  // Files with macros carry vbaProject.bin and are refused.
  if (!names.includes("[Content_Types].xml") || names.includes("vbaProject.bin")) return null;
  if (names.includes("word/document.xml")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (names.includes("xl/workbook.xml")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return null;
}

function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  const start = bytes.subarray(0, 4_096);
  // Scripts and markup would run or render; plain notes and CSV files do not start like this.
  const head = Buffer.from(start)
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart()
    .slice(0, 64)
    .toLowerCase();
  if (head.startsWith("#!") || head.startsWith("<")) return false;
  if (start.some((byte) => byte === 0 || (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13))) return false;
  try {
    // A cut in the middle of the last character is not an error.
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.length > start.length ? start.subarray(0, start.length - 4) : start, {
      stream: true,
    });
    return true;
  } catch {
    return false;
  }
}

export type FileProblem = "too_large" | "wrong_type" | "unreadable" | "missing";

export function checkContent(
  kind: FileKind,
  bytes: Uint8Array,
): { ok: true; mime: string } | { ok: false; problem: FileProblem } {
  const limit = kind === "photo" ? MAX_PHOTO_BYTES : MAX_DOCUMENT_BYTES;
  if (bytes.length > limit) return { ok: false, problem: "too_large" };
  const mime = sniffType(bytes);
  const allowed: readonly string[] = kind === "photo" ? PHOTO_TYPES : [...DOCUMENT_TYPES, ...PHOTO_TYPES];
  return mime && allowed.includes(mime) ? { ok: true, mime } : { ok: false, problem: "wrong_type" };
}

/** A display name without folders, control characters or characters that break a download header. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  return (
    base
      .replace(/[\u0000-\u001f\u007f"<>]/g, "")
      .trim()
      .slice(0, 150) || "file"
  );
}
