/** A WhatsApp template as it is kept here: its text, and the CRM field for each gap. Browser safe. */

export type ChannelTemplate = {
  id: string;
  name: string;
  language: string | null;
  state: string | null;
  reason: string | null;
  text: string;
  /** The CRM field for each gap, in order. Empty: typed by hand when it is sent. */
  fields: string[];
};
export type StoredBlock = { type: string; text?: string; fields?: string[] };
export const gapsOf = (text: string): number => new Set([...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1])).size;

export function templateOf(row: {
  id: string;
  name: string;
  language: string | null;
  state: string | null;
  stateReason: string | null;
  blocks: unknown;
}): ChannelTemplate {
  const [block] = (row.blocks as StoredBlock[]) ?? [];
  const text = block?.text ?? "";
  const { id, name, language, state, stateReason: reason } = row;
  return {
    id,
    name,
    language,
    state,
    reason,
    text,
    fields: Array.from({ length: gapsOf(text) }, (_, i) => block?.fields?.[i] ?? ""),
  };
}

/** The words with their values. A gap without a value stays visible. */
export function filledTemplate(text: string, values: readonly string[]): string {
  const names: string[] = [];
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => {
    if (!names.includes(name)) names.push(name);
    return values[names.indexOf(name)] || whole;
  });
}
