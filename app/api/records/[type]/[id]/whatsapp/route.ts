import { noteWhatsappOpened, startWhatsapp, whatsappInput } from "@/lib/channels/open-whatsapp";
import { api, readBody } from "@/lib/http/api";
import { definitionFromPath } from "@/lib/records/requests";

type Params = { type: string; id: string };

export const GET = api<Params>(({ context, params }) => startWhatsapp(context, definitionFromPath(params.type), params.id));

/** Notes in the timeline that WhatsApp was opened with this text. */
export const POST = api<Params>(async ({ request, context, params }) => {
  const input = await readBody(request, whatsappInput);
  await noteWhatsappOpened(context, definitionFromPath(params.type), params.id, input);
});
