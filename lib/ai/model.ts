import type { z } from "zod";

export type ModelUsage = { inputTokens: number; outputTokens: number };

/** Something the model may look up or do while it answers. `schema` is the JSON Schema of its input. */
export type ModelTool = { name: string; description: string; schema: Record<string, unknown> };

export type ModelTools = {
  list: ModelTool[];
  /** Does what was asked and returns what the model is told about it. A wrong input is answered, not thrown. */
  run: (name: string, input: unknown) => Promise<string>;
  /** How many calls one answer may take, whichever provider asks for them. */
  most: number;
};

/** One question to a model whose answer must fit a schema. Tests pass a stand-in. */
export type ModelCall = <S extends z.ZodTypeAny>(request: ModelRequest<S>) => Promise<ModelAnswer<S>>;

export type ModelRequest<S extends z.ZodTypeAny> = {
  system: string;
  user: string;
  schema: S;
  jsonSchema: { name: string; schema: Record<string, unknown> };
  tools?: ModelTools;
};

export type ModelAnswer<S extends z.ZodTypeAny> = { data: z.infer<S>; usage: ModelUsage; model: string };

export class ModelError extends Error {
  constructor(
    message: string,
    readonly usage: ModelUsage = { inputTokens: 0, outputTokens: 0 },
    /** HTTP status when the provider answered with an error; absent for timeouts and network failures. */
    readonly status?: number,
    /** True when the provider could not be reached at all (timeout, network). */
    readonly unreachable = false,
  ) {
    super(message);
  }
}

/** The time one request may take: the caller's limit, or what is left of the whole answer. */
export function waitFor(timeoutMs: number, timeLeft: (() => number) | undefined, usage: ModelUsage) {
  const wait = Math.min(timeoutMs, timeLeft?.() ?? timeoutMs);
  if (wait < 1_000) throw new ModelError("The model took too long over its look-ups", usage);
  return wait;
}

/** Reads the model's text as JSON that fits the schema. */
export function readAnswer<S extends z.ZodTypeAny>(text: string, schema: S, usage: ModelUsage): z.infer<S> {
  // A plain reply may wrap the JSON in a code fence.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  let parsed: unknown;
  try {
    parsed = JSON.parse((fenced ? fenced[1] : text).trim());
  } catch {
    throw new ModelError("The model returned invalid JSON", usage);
  }
  const checked = schema.safeParse(parsed);
  if (!checked.success)
    throw new ModelError(`The model output failed validation: ${checked.error.issues[0]?.message ?? "invalid"}`, usage);
  return checked.data;
}
