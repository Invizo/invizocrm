import { api } from "@/lib/http/api";
import { listPoints } from "@/lib/properties/points";
import { listQueryOf } from "@/lib/records/requests";

export const GET = api(async ({ request, context }) => listPoints(context, listQueryOf(request.url)));
