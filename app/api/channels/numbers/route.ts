import { addNumber, numberInput, offeredNumbers } from "@/lib/channels/account";
import { api, readBody } from "@/lib/http/api";

/** The numbers at the provider that can still be connected. */
export const GET = api(({ context }) => offeredNumbers(context));
export const POST = api(async ({ request, context }) => addNumber(context, await readBody(request, numberInput)));
