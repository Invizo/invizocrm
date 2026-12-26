// What a flow is made of. Shared by the editor in the browser and the server, so it imports nothing of either.
import { z } from "zod";
import { PURPOSES } from "@/lib/records/definitions";

export const MAX_STEPS = 60;
export const MAX_DEPTH = 4;
export const MIN_BUTTONS = 2;
export const MAX_BUTTONS = 6;
export const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export const DETAILS = ["email", "phone", "name", "answer"] as const;
export type Detail = (typeof DETAILS)[number];
/** Which properties a step shows. Nothing chosen shows the newest ones. */
export type HomesFilter = {
  purpose?: (typeof PURPOSES)[number] | null;
  area?: string | null;
  bedrooms?: number | null;
  maxPrice?: number | null;
};

export type Step =
  | { id: string; type: "message"; text: string }
  | { id: string; type: "buttons"; text: string; options: Option[] }
  | { id: string; type: "ask"; text: string; detail: Detail }
  | { id: string; type: "article"; articleId: string }
  | ({ id: string; type: "homes"; text: string } & HomesFilter)
  | { id: string; type: "viewing"; text: string }
  | { id: string; type: "valuation"; text: string }
  | { id: string; type: "bot" }
  | { id: string; type: "person"; priority?: (typeof PRIORITIES)[number] | null; tag?: string | null }
  | { id: string; type: "end" };
export type StepType = Step["type"];
export type ButtonsStep = Extract<Step, { type: "buttons" }>;
export type AskStep = Extract<Step, { type: "ask" }>;
export type HomesStep = Extract<Step, { type: "homes" }>;
export type ViewingStep = Extract<Step, { type: "viewing" }>;
export type ValuationStep = Extract<Step, { type: "valuation" }>;
export type PersonStep = Extract<Step, { type: "person" }>;
/** A button leads to its own steps, or back to the start of the flow. */
export type Option = { id: string; label: string; restart?: boolean; steps: Step[] };

export type Trigger = { type: "new" } | { type: "words"; values: string[] } | { type: "pages"; values: string[] };
export type Definition = { trigger: Trigger; steps: Step[] };

export const STEP_NAMES: Record<StepType, string> = {
  message: "Send a message",
  buttons: "Offer buttons",
  ask: "Ask for a detail",
  article: "Share an article",
  homes: "Show properties",
  viewing: "Offer viewing times",
  valuation: "Offer a valuation visit",
  bot: "Let the chatbot answer",
  person: "Hand to a person",
  end: "Finish",
};
/** Nothing in the same list runs after one of these. */
export const CLOSING: readonly StepType[] = ["buttons", "bot", "person", "end"];

const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const text = z.string().max(600);

const step: z.ZodType<Step> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ id, type: z.literal("message"), text }),
    z.object({
      id,
      type: z.literal("buttons"),
      text,
      options: z
        .array(z.object({ id, label: z.string().max(40), restart: z.boolean().optional(), steps: z.array(step).max(MAX_STEPS) }))
        .max(MAX_BUTTONS),
    }),
    z.object({ id, type: z.literal("ask"), text, detail: z.enum(DETAILS) }),
    z.object({ id, type: z.literal("article"), articleId: z.string().max(60) }),
    z.object({
      id,
      type: z.literal("homes"),
      text,
      purpose: z.enum(PURPOSES).nullish(),
      area: z.string().max(80).nullish(),
      bedrooms: z.number().int().min(0).max(20).nullish(),
      maxPrice: z.number().positive().max(1e12).nullish(),
    }),
    z.object({ id, type: z.literal("viewing"), text }),
    z.object({ id, type: z.literal("valuation"), text }),
    z.object({ id, type: z.literal("bot") }),
    z.object({ id, type: z.literal("person"), priority: z.enum(PRIORITIES).nullish(), tag: z.string().max(32).nullish() }),
    z.object({ id, type: z.literal("end") }),
  ]),
);

const values = z.array(z.string().trim().max(200)).max(20);

/** The shape a draft may be saved in. It may still be unfinished; publishing asks for more. */
export const definitionSchema: z.ZodType<Definition> = z
  .object({
    trigger: z.discriminatedUnion("type", [
      z.object({ type: z.literal("new") }),
      z.object({ type: z.literal("words"), values }),
      z.object({ type: z.literal("pages"), values }),
    ]),
    steps: z.array(step).max(MAX_STEPS),
  })
  .superRefine((definition, context) => {
    const size = measure(definition.steps);
    if (size.steps > MAX_STEPS) context.addIssue({ code: "custom", message: `A flow can have at most ${MAX_STEPS} steps.` });
    if (size.depth > MAX_DEPTH) context.addIssue({ code: "custom", message: `Buttons can go at most ${MAX_DEPTH} levels deep.` });
  });

/** Total steps, and how many button steps sit inside one another. */
export function measure(list: Step[]): { steps: number; depth: number } {
  let steps = list.length;
  let depth = 0;
  for (const item of list) {
    if (item.type !== "buttons") continue;
    const inside = item.options.map((option) => measure(option.steps));
    steps += inside.reduce((sum, m) => sum + m.steps, 0);
    depth = Math.max(depth, 1 + Math.max(0, ...inside.map((m) => m.depth)));
  }
  return { steps, depth };
}

export function articleIds(list: Step[]): string[] {
  return list.flatMap((item) =>
    item.type === "article"
      ? [item.articleId]
      : item.type === "buttons"
        ? item.options.flatMap((option) => articleIds(option.steps))
        : [],
  );
}

const SECRETS =
  /pass ?word|passwort|passcode|mot de passe|contraseña|credit ?card|card ?number|\bcvv\b|\bcvc\b|\biban\b|\bpin\b/i;

export type Problem = { stepId: string | null; message: string };

/** The first thing that keeps a flow from being published, naming the step; null when it is ready. */
export function publishProblem(definition: Definition, published: ReadonlySet<string>): Problem | null {
  const { trigger } = definition;
  if (trigger.type !== "new" && !trigger.values.some((v) => v.trim()))
    return {
      stepId: null,
      message:
        trigger.type === "words"
          ? "Add at least one word that starts this flow."
          : "Add at least one page path that starts this flow.",
    };
  if (trigger.type === "pages" && trigger.values.some((v) => v.trim() && !/^\/[^\s*]*\*?$/.test(v.trim())))
    return { stepId: null, message: "Page paths start with / and may end with *." };
  if (!definition.steps.length) return { stepId: null, message: "The flow has no steps. Add one." };
  const seen = new Set<string>();

  function walk(list: Step[], prefix: string): Problem | null {
    for (const [index, item] of list.entries()) {
      const where = `${prefix} ${index + 1}`;
      const at = (message: string): Problem => ({ stepId: item.id, message });
      if (seen.has(item.id)) return at(`${where} is a duplicate. Remove it and add it again.`);
      seen.add(item.id);
      if (index > 0 && CLOSING.includes(list[index - 1].type))
        return at(`${where} never runs: nothing continues after “${STEP_NAMES[list[index - 1].type]}”.`);
      if ("text" in item && !item.text.trim()) return at(`${where} has no text.`);
      if (item.type === "ask" && SECRETS.test(item.text))
        return at(`${where} asks for a password or payment details. A flow may not.`);
      if (item.type === "article" && !published.has(item.articleId))
        return at(`${where} shares an article that is not published.`);
      if (item.type === "buttons") {
        if (item.options.length < MIN_BUTTONS) return at(`${where} needs at least ${MIN_BUTTONS} buttons.`);
        const labels = new Set<string>();
        for (const [number, option] of item.options.entries()) {
          const label = option.label.trim().toLowerCase();
          if (!label) return at(`${where}, button ${number + 1} has no label.`);
          if (labels.has(label)) return at(`${where} has two buttons with the same label.`);
          labels.add(label);
          if (option.restart) continue;
          if (!option.steps.length) return at(`${where}, button ${number + 1} leads nowhere. Add a step.`);
          const inside = walk(option.steps, `${where}, button ${number + 1}, step`);
          if (inside) return inside;
        }
      }
    }
    const last = list.at(-1);
    if (last && !CLOSING.includes(last.type))
      return {
        stepId: last.id,
        message: `${prefix} ${list.length} has nothing after it. End with buttons, the chatbot, a person or “${STEP_NAMES.end}”.`,
      };
    return null;
  }
  return walk(definition.steps, "Step");
}
