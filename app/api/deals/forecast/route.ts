import { forecast } from "@/lib/deals/deals";
import { api } from "@/lib/http/api";
import { listQueryOf } from "@/lib/records/requests";

export const GET = api(async ({ request, context }) => ({ stages: await forecast(context, listQueryOf(request.url)) }));
