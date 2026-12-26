import { simpleParser, type Attachment } from "mailparser";
import { plain } from "@/lib/mailbox/client";

/** Reads a whole message: its text, its layout and what is attached. */

export type MailPart = { name: string; type: string; size: number; part: number };
export type MailBody = { text: string; html: string | null; files: MailPart[]; snippet: string };
const MOST_TEXT = 200_000;
const MOST_HTML = 1_500_000;

/** Pictures that stand inside the text are part of it, not files. */
const isFile = (file: Attachment) => !(file.related && file.contentId) || !file.contentType.startsWith("image/");
const fileName = (file: Attachment, index: number) =>
  plain((file.filename ?? "").replace(/[/\\\r\n"]/g, " ").trim(), 150) || `file-${index + 1}`;

export async function readMail(raw: Buffer): Promise<MailBody> {
  let mail = await simpleParser(raw);
  if (typeof mail.html === "string" && mail.html.length > MOST_HTML) mail = await simpleParser(raw, { skipImageLinks: true });
  // A layout that was cut in the middle would show nonsense, so then only the text is left.
  const html = typeof mail.html === "string" && mail.html.length <= MOST_HTML ? plain(mail.html, MOST_HTML) : null;
  const text = plain(mail.text ?? "", MOST_TEXT);
  return {
    ...{ text, html },
    files: mail.attachments.flatMap((file, part) =>
      isFile(file) ? [{ name: fileName(file, part), type: plain(file.contentType, 100), size: file.size, part }] : [],
    ),
    snippet: snippetOf(text),
  };
}

/** The first words, without what was quoted. */
export const snippetOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.startsWith(">"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

export async function readPart(raw: Buffer, part: number): Promise<{ name: string; type: string; content: Buffer } | null> {
  const file = (await simpleParser(raw, { skipImageLinks: true })).attachments[part];
  return file ? { name: fileName(file, part), type: file.contentType, content: file.content } : null;
}

/** Every file of a message, to pass it on. */
export async function readFiles(raw: Buffer): Promise<{ filename: string; contentType: string; content: Buffer }[]> {
  const { attachments } = await simpleParser(raw, { skipImageLinks: true });
  return attachments.flatMap((file, part) =>
    isFile(file) ? [{ filename: fileName(file, part), contentType: file.contentType, content: file.content }] : [],
  );
}
