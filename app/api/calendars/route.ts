import { readCalendars } from "@/lib/calendar/outside/accounts";
import { api } from "@/lib/http/api";

export const GET = api(async ({ context }) => readCalendars(context));
