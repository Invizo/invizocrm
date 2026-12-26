import { disconnectAccount } from "@/lib/calendar/outside/accounts";
import { api } from "@/lib/http/api";

export const DELETE = api<{ id: string }>(async ({ context, params }) => disconnectAccount(context, params.id));
