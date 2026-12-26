import { z } from "zod";
import { FIELD_NAMES } from "@/lib/templates/fields";

// Browser safe.
export const MOST_BLOCKS = 30;
/** The most homes one email carries. */
export const MOST_HOMES = 10;

const text = z.string().trim().min(1, "Write something here or remove the block.").max(5000);
export const mailBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: text.max(200) }),
  z.object({ type: z.literal("text"), text }),
  z.object({
    type: z.literal("button"),
    label: text.max(60),
    url: z.union([
      z.url({ protocol: /^https?$/, error: "Enter a web address that starts with https://." }),
      z.literal("{property.link}"),
    ]),
  }),
  /** The homes are chosen while writing. An empty list in a template means: the home of the record it is used on. */
  z.object({ type: z.literal("homes"), ids: z.array(z.string()).max(MOST_HOMES).default([]) }),
  z.object({ type: z.literal("line") }),
]);
export type MailBlock = z.infer<typeof mailBlock>;
export const mailBlocks = z.array(mailBlock).min(1, "Add at least one block.").max(MOST_BLOCKS);

const FIELD = /\{([a-z]+\.[a-z_]+)\}/g;

export const textsOf = (blocks: readonly MailBlock[]): string[] =>
  blocks.flatMap((block) => (block.type === "button" ? [block.label, block.url] : "text" in block ? [block.text] : []));

/** The names in curly brackets, each once. */
export const usedFields = (texts: readonly string[]): string[] => [
  ...new Set(texts.flatMap((entry) => [...entry.matchAll(FIELD)].map((match) => match[1]))),
];
/** Names that are not on the allowed list. */
export const unknownFields = (texts: readonly string[]): string[] =>
  usedFields(texts).filter((name) => !(FIELD_NAMES as readonly string[]).includes(name));

export type FieldValues = Record<string, string | null>;
/** Puts the values in. A missing one stays in its brackets, so nobody can overlook it. */
export const fillText = (entry: string, values: FieldValues): string =>
  entry.replace(FIELD, (whole, name: string) => values[name] || whole);

export const fillBlocks = (blocks: readonly MailBlock[], values: FieldValues): MailBlock[] =>
  blocks.map((block) => {
    if (block.type === "button") return { ...block, label: fillText(block.label, values), url: fillText(block.url, values) };
    return "text" in block ? { ...block, text: fillText(block.text, values) } : block;
  });
