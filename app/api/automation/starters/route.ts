import { z } from "zod";
import { STARTER_KEYS } from "@/lib/automation/starters";
import { addStarter } from "@/lib/automation/store";
import { api, readBody } from "@/lib/http/api";

const input = z.object({ key: z.enum(STARTER_KEYS) });

export const POST = api(async ({ request, context }) => addStarter(context, (await readBody(request, input)).key));
