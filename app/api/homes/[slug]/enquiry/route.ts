import { openApi, readBody } from "@/lib/http/api";
import { enquiryInput, sendEnquiry } from "@/lib/properties/public";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";

export const POST = openApi<{ slug: string }>(async ({ request, params }) => {
  await limitUse(`enquiry:${callerAddress(request)}`, 10, 600);
  await sendEnquiry(params.slug, await readBody(request, enquiryInput));
});
