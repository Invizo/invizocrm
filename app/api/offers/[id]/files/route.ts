import { startOfferFile } from "@/lib/deals/offers";
import { api, readBody } from "@/lib/http/api";
import { fileInput, sendable } from "@/lib/records/files";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  sendable(startOfferFile(context, params.id, await readBody(request, fileInput))),
);
