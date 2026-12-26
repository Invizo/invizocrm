import { api, readBody } from "@/lib/http/api";
import { connectImap, imapInput, readMailboxes } from "@/lib/mailbox/accounts";

export const GET = api(({ context }) => readMailboxes(context));

/** Connects a mailbox by its own servers. Both are tried before anything is kept. */
export const POST = api(async ({ request, context }) => {
  await connectImap(context, await readBody(request, imapInput));
});
