import { changeNumber, numberChange, removeNumber } from "@/lib/channels/account";
import { api, readBody } from "@/lib/http/api";

type Params = { id: string };
export const PATCH = api<Params>(async ({ request, context, params }) =>
  changeNumber(context, params.id, await readBody(request, numberChange)),
);
export const DELETE = api<Params>(({ context, params }) => removeNumber(context, params.id));
