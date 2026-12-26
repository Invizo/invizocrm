import { readSession } from "@/lib/access/context";
import { agree, agreeInput } from "@/lib/apps/agree";
import { api, readBody } from "@/lib/http/api";

/** The person's answer on the agreement page. The reply says where their browser goes next: back to the app. */
export const POST = api(async ({ request, context }) => {
  const input = await readBody(request, agreeInput);
  return agree(context, input, request.headers, { method: (await readSession())?.method });
});
