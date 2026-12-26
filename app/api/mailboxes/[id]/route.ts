import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { changeMailbox, disconnectMailbox, mailboxChange } from "@/lib/mailbox/accounts";

type Params = { id: string };

export const PATCH = api<Params>(async ({ request, context, params }) => {
  await changeMailbox(context, params.id, await readBody(request, mailboxChange));
});

/** Ends the access. `keep` decides what happens to the messages that are here. */
export const DELETE = api<Params>(async ({ request, context, params }) => {
  const { keep } = await readBody(request, z.object({ keep: z.boolean() }));
  await disconnectMailbox(context, params.id, keep);
});
