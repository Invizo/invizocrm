import { api, readBody } from "@/lib/http/api";
import { consentInput, consentOf, setConsent } from "@/lib/records/consent";
import { definitionFromPath } from "@/lib/records/requests";

type Params = { type: string; id: string };

export const GET = api<Params>(async ({ context, params }) => ({
  channels: await consentOf(context, definitionFromPath(params.type), params.id),
}));

export const POST = api<Params>(async ({ request, context, params }) => {
  await setConsent(context, definitionFromPath(params.type), params.id, await readBody(request, consentInput));
});
