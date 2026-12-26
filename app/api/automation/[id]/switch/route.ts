import { z } from "zod";
import { switchRule } from "@/lib/automation/store";
import { api, readBody } from "@/lib/http/api";

const input = z.object({ enabled: z.boolean() });

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  switchRule(context, params.id, (await readBody(request, input)).enabled),
);
