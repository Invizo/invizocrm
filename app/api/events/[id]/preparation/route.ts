import { prepareVisit } from "@/lib/calendar/preparation";
import { api } from "@/lib/http/api";
import { supportMember } from "@/lib/support/access";

export const GET = api<{ id: string }>(async ({ context, params }) =>
  prepareVisit(context, params.id, (await supportMember(context))?.permissions ?? null),
);
