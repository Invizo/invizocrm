/** A piece of message text: plain, bold, code, or a web link. */
export type Inline = { kind: "text" | "bold" | "code"; text: string } | { kind: "link"; text: string; href: string };
/** A block of a message: a paragraph (line breaks kept) or a list. */
export type Block = { kind: "p"; inline: Inline[] } | { kind: "ul" | "ol"; items: Inline[][]; start?: number };

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"']+)/g;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;

/** Bold, code and links in one line of text. Only http and https addresses become links. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    let end = at + m[0].length;
    let piece: Inline;
    if (m[1] !== undefined) piece = { kind: "bold", text: m[1] };
    else if (m[2] !== undefined) piece = { kind: "code", text: m[2] };
    else if (m[3] !== undefined) piece = { kind: "link", text: m[3], href: m[4] };
    else {
      // A sentence's closing punctuation is not part of the address.
      const href = m[5].replace(/[.,;:!?)\]]+$/, "");
      end = at + href.length;
      piece = { kind: "link", text: href, href };
    }
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    out.push(piece);
    last = end;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** Splits a message into paragraphs and lists. Blank lines separate paragraphs; single line breaks stay inside one. */
export function parseMessage(body: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", inline: parseInline(para.join("\n")) });
    para = [];
  };
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    if (!line.trim()) {
      flush();
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (!bullet && !numbered) {
      para.push(line);
      continue;
    }
    flush();
    const kind = bullet ? "ul" : "ol";
    const item = parseInline(bullet ? bullet[1] : numbered![2]);
    const previous = blocks[blocks.length - 1];
    if (previous && previous.kind === kind) previous.items.push(item);
    else blocks.push(kind === "ul" ? { kind, items: [item] } : { kind, items: [item], start: Number(numbered![1]) });
  }
  flush();
  return blocks;
}

const WORDS = /(?:\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\)|`[^`\n]+`|[^\s*`[]+|\S)\s*|\s+/g;

/** The words of a message for writing it out one by one: bold, code and links stay whole, so no mark is ever seen. */
export function messageWords(body: string): string[] {
  return body.match(WORDS) ?? [];
}

/** Long enough that the inbox folds it behind "Show more". */
export function isLongMessage(body: string) {
  return body.length > 700 || body.split("\n").length > 12;
}
