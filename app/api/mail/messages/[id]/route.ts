import { api, readBody } from "@/lib/http/api";
import { changeMessage, messageChange, readMessage } from "@/lib/mailbox/read";

type Params = { id: string };

/** The cleaned message. `images=1` is asked for by a person who wants to see pictures from other servers. */
export const GET = api<Params>(({ request, context, params }) =>
  readMessage(context, params.id, new URL(request.url).searchParams.get("images") === "1"),
);

export const PATCH = api<Params>(async ({ request, context, params }) => {
  await changeMessage(context, params.id, await readBody(request, messageChange));
});
