import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { changePerson, membershipInput, setActive } from "@/lib/workspace/people";

const body = z.union([z.object({ active: z.boolean() }), membershipInput]);

export const PATCH = api<{ userId: string }>(async ({ request, context, params }) => {
  requireSettings(context, "people");
  const input = await readBody(request, body);
  if ("active" in input) await setActive(context, params.userId, input.active);
  else await changePerson(context, params.userId, input);
});
