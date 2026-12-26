import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { giveBack, readOrigin } from "@/lib/listings/sources";

type Params = { id: string };
export const GET = api<Params>(({ context, params }) => readOrigin(context, params.id));
/** Takes the value of the source again for one field. */
export const POST = api<Params>(async ({ request, context, params }) => {
  const { field } = await readBody(request, z.object({ field: z.string().max(40) }));
  await giveBack(context, params.id, field);
});
