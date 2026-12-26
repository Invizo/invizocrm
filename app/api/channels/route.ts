import { accountInput, readChannels, removeAccount, saveAccount } from "@/lib/channels/account";
import { api, readBody } from "@/lib/http/api";

export const GET = api(({ context }) => readChannels(context));
export const POST = api(async ({ request, context }) => saveAccount(context, await readBody(request, accountInput)));
export const DELETE = api(({ context }) => removeAccount(context));
