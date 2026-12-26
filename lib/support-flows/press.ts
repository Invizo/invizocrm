import { z } from "zod";

/** A pressed flow button, as both chat routes accept it. */
export const flowPressSchema = z.object({
  ticketId: z.string().max(60).nullish(),
  flowId: z.string().max(60).nullish(),
  versionId: z.string().max(60).nullish(),
  stepId: z.string().max(40),
  optionId: z.string().max(40),
  /** The language of the chat window. */
  lang: z.string().max(20).nullish(),
  path: z
    .string()
    .max(500)
    .nullish()
    .transform((v) => v ?? null),
});
