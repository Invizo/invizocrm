import { api, readBody } from "@/lib/http/api";
import { supportAsker } from "@/lib/support/access";
import { createLeadFrom, linkInput, linkPerson, newLeadInput, readPerson } from "@/lib/support/conversation-person";

type Params = { id: string };

export const GET = api<Params>(async ({ context, params }) => readPerson(await supportAsker(context), params.id));

/** Makes a lead from the conversation and links it. */
export const POST = api<Params>(async ({ request, context, params }) =>
  createLeadFrom(await supportAsker(context), params.id, await readBody(request, newLeadInput)),
);

/** Links the conversation to a lead or contact, or takes the link away. */
export const PATCH = api<Params>(async ({ request, context, params }) => {
  const { person } = await readBody(request, linkInput);
  await linkPerson(await supportAsker(context), params.id, person);
  return {};
});
