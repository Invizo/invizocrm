export type Passage = { heading: string; body: string; link: string | null };

const MAX_WORDS = 350;

const words = (text: string) => text.split(/\s+/).filter(Boolean);

/** Splits one over-long block on sentence ends, then on words, so no passage passes the cap. */
function splitLong(text: string): string[] {
  if (words(text).length <= MAX_WORDS) return [text];
  const sentences = text.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let current: string[] = [];
  let count = 0;
  for (const sentence of sentences) {
    const n = words(sentence).length;
    if (n > MAX_WORDS) {
      if (current.length) out.push(current.join(" "));
      current = [];
      count = 0;
      const w = words(sentence);
      for (let i = 0; i < w.length; i += MAX_WORDS) out.push(w.slice(i, i + MAX_WORDS).join(" "));
      continue;
    }
    if (count + n > MAX_WORDS && current.length) {
      out.push(current.join(" "));
      current = [];
      count = 0;
    }
    current.push(sentence);
    count += n;
  }
  if (current.length) out.push(current.join(" "));
  return out;
}

/** Packs paragraphs (tables stay in one piece) into passages of at most MAX_WORDS words. */
function pack(blocks: string[]): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let count = 0;
  const flush = () => {
    if (current.length) out.push(current.join("\n\n"));
    current = [];
    count = 0;
  };
  for (const block of blocks.flatMap(splitLong)) {
    const n = words(block).length;
    if (count + n > MAX_WORDS) flush();
    current.push(block);
    count += n;
  }
  flush();
  return out;
}

/** Heading trail ("Title > Section > Subsection") on every passage, so a retrieved passage says where it is from. */
export function splitIntoPassages(input: { title: string; markdown: string; link?: string | null }): Passage[] {
  const link = input.link ?? null;
  const lines = input.markdown.replace(/\r\n?/g, "\n").split("\n");
  const trail: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [{ heading: input.title, lines: [] }];
  let inCode = false;
  for (const line of lines) {
    if (line.startsWith("```")) inCode = !inCode;
    const h = !inCode ? /^(#{1,4})\s+(.*\S)\s*$/.exec(line) : null;
    if (h) {
      trail.length = Math.max(0, h[1].length - 1);
      trail[trail.length] = h[2].replace(/[*_`]/g, "");
      sections.push({ heading: [input.title, ...trail].filter(Boolean).join(" > "), lines: [] });
    } else sections[sections.length - 1].lines.push(line);
  }
  const passages: Passage[] = [];
  for (const section of sections) {
    const blocks = section.lines
      .join("\n")
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);
    for (const body of pack(blocks)) passages.push({ heading: section.heading, body, link });
  }
  return passages;
}
