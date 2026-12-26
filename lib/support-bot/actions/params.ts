/**
 * What a custom bot action accepts. The model proposes values as text; they are
 * read against these definitions before anything is sent, and a value that does not fit stops the run.
 */
import { z } from "zod";

export const PARAM_TYPES = ["string", "number", "boolean"] as const;
export type ParamType = (typeof PARAM_TYPES)[number];
export type ActionParam = { name: string; type: ParamType; description: string; required: boolean; options?: string[] };
export type ActionArguments = Record<string, string | number | boolean>;

export const MAX_PARAMS = 6;
export const MAX_ARGUMENT_LENGTH = 500;

/** Who the visitor is comes from the conversation, so an action cannot ask the model for it. */
const IDENTITY_NAME = /^(user|visitor|customer|contact|account)(_?(id|key|email|phone|name))?$|^(email|phone)$/;
export const isIdentityName = (name: string) => IDENTITY_NAME.test(name);

const paramSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, numbers and underscores, starting with a letter"),
  type: z.enum(PARAM_TYPES),
  description: z.string().trim().min(1, "Say what this value is").max(200),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
});

export const paramsSchema = z
  .array(paramSchema)
  .max(MAX_PARAMS, `An action takes ${MAX_PARAMS} values at most`)
  .superRefine((params, ctx) => {
    const seen = new Set<string>();
    params.forEach((param, index) => {
      if (seen.has(param.name)) ctx.addIssue({ code: "custom", path: [index, "name"], message: `"${param.name}" is used twice` });
      seen.add(param.name);
      if (isIdentityName(param.name))
        ctx.addIssue({
          code: "custom",
          path: [index, "name"],
          message: `"${param.name}" identifies the visitor. Invizo sends who the visitor is with every request, so remove this value.`,
        });
      if (param.options?.length && param.type !== "string")
        ctx.addIssue({ code: "custom", path: [index, "options"], message: "Only a text value can have a list of choices" });
    });
  });

/** Stored definitions, read back leniently: a row that no longer parses has no parameters rather than breaking the bot. */
export function readParams(stored: unknown): ActionParam[] {
  const parsed = paramsSchema.safeParse(stored);
  return parsed.success
    ? parsed.data.map((p) =>
        p.options?.length ? p : { name: p.name, type: p.type, description: p.description, required: p.required },
      )
    : [];
}

export type Proposed = { name: string; value: string }[];

/**
 * Turns what the model proposed into typed arguments, or says why not. Unknown names, a missing required value,
 * a value of the wrong type or outside the allowed choices all refuse the whole run.
 */
export function readArguments(
  params: ActionParam[],
  proposed: Proposed,
): { ok: true; values: ActionArguments } | { ok: false; error: string } {
  const byName = new Map(params.map((p) => [p.name, p]));
  const values: ActionArguments = {};
  for (const { name, value } of proposed) {
    const param = byName.get(name);
    if (!param) return { ok: false, error: `Unknown value "${name.slice(0, 40)}"` };
    const text = String(value ?? "").trim();
    if (!text) continue;
    if (text.length > MAX_ARGUMENT_LENGTH) return { ok: false, error: `"${name}" is too long` };
    if (param.type === "number") {
      if (!/^-?\d+(\.\d+)?$/.test(text)) return { ok: false, error: `"${name}" must be a number` };
      values[name] = Number(text);
    } else if (param.type === "boolean") {
      if (text !== "true" && text !== "false") return { ok: false, error: `"${name}" must be true or false` };
      values[name] = text === "true";
    } else {
      if (param.options?.length && !param.options.includes(text))
        return { ok: false, error: `"${name}" must be one of the allowed choices` };
      values[name] = text;
    }
  }
  const missing = params.find((p) => p.required && !(p.name in values));
  if (missing) return { ok: false, error: `"${missing.name}" is missing` };
  return { ok: true, values };
}
