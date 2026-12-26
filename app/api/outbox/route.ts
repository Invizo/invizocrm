import { api, readBody } from "@/lib/http/api";
import { dropOutbox, listOutbox, outboxAction, retryOutbox } from "@/lib/outbox/admin";

export const GET = api(({ context }) => listOutbox(context));
export const POST = api(async ({ request, context }) => {
  const { choice, action } = await readBody(request, outboxAction);
  return { count: await (action === "retry" ? retryOutbox : dropOutbox)(context, choice) };
});
