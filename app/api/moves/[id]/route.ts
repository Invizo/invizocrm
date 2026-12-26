import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { changeMove, dropMove } from "@/lib/moves/moves";

const input = z.strictObject({
  skipKnown: z.boolean().optional(),
  withoutLinks: z.boolean().optional(),
  stages: z
    .record(z.string().max(200), z.string().max(40))
    .refine((value) => Object.keys(value).length <= 200)
    .optional(),
});

export const PATCH = api<{ id: string }>(async ({ request, context, params }) =>
  changeMove(context, params.id, await readBody(request, input)),
);
export const DELETE = api<{ id: string }>(async ({ context, params }) => dropMove(context, params.id));
