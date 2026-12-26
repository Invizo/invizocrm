import { beginConnect } from "@/lib/calendar/outside/accounts";
import { connectAnswer } from "@/lib/calendar/outside/connect-answer";
import { api, readBody } from "@/lib/http/api";
import { providerInput } from "@/lib/mailbox/accounts";

/** The address of the page where Google or Microsoft asks for permission. */
export const POST = api(async ({ request, context }) => {
  const { provider, ...mailbox } = await readBody(request, providerInput);
  return connectAnswer(await beginConnect(context, provider, mailbox));
});
