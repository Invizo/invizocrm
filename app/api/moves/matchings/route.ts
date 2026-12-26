import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { MOVE_KINDS } from "@/lib/moves/fields";
import { saveMatching } from "@/lib/moves/moves";

/** Also takes the file another installation saved, as it is. */
const input = z.strictObject({
  format: z.literal("invizocrm-matching").optional(),
  version: z.literal(1).optional(),
  name: z.string().trim().min(1, "Enter a name.").max(80),
  kind: z.enum(MOVE_KINDS),
  columns: z
    .record(z.string().max(300), z.string().max(40).nullable())
    .refine((value) => Object.keys(value).length <= 300, "This matching has too many columns."),
});

export const POST = api(async ({ request, context }) => saveMatching(context, await readBody(request, input)));
