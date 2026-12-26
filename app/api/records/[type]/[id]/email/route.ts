import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { definitionFromPath } from "@/lib/records/requests";
import { mailInput, previewMail, sendMail, startMail } from "@/lib/templates/write";

type Params = { type: string; id: string };
const body = z.object({ action: z.enum(["preview", "send"]) }).and(mailInput);

export const GET = api<Params>(({ request, context, params }) =>
  startMail(context, definitionFromPath(params.type), params.id, new URL(request.url).searchParams.get("template")),
);

export const POST = api<Params>(async ({ request, context, params }) => {
  const { action, ...input } = await readBody(request, body);
  const definition = definitionFromPath(params.type);
  return action === "send" ? sendMail(context, definition, params.id, input) : previewMail(context, definition, params.id, input);
});
