import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { MERGE_CHOICES, mergeContacts } from "@/lib/records/duplicates";

const id = z.string().max(40);
const mergeInput = z.object({ keepId: id, otherId: id, fromOther: z.array(z.enum(MERGE_CHOICES)) });

export const POST = api(async ({ request, context }) => {
  const { keepId, otherId, fromOther } = await readBody(request, mergeInput);
  await mergeContacts(context, keepId, otherId, fromOther);
});
