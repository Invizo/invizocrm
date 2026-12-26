import { checkNow } from "@/lib/channels/account";
import { api } from "@/lib/http/api";

export const POST = api(({ context }) => checkNow(context));
