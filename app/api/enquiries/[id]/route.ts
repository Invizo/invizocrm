import { api, readBody } from "@/lib/http/api";
import { decideEnquiry, enquiryDecision } from "@/lib/intake/review";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  decideEnquiry(context, params.id, await readBody(request, enquiryDecision)),
);
