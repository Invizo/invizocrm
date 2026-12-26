import { dealDetail } from "@/lib/deals/deals";
import { api } from "@/lib/http/api";

export const GET = api<{ id: string }>(async ({ context, params }) => dealDetail(context, params.id));
