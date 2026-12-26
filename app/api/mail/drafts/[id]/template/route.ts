import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { fillDraft } from "@/lib/mailbox/drafts";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  fillDraft(context, params.id, (await readBody(request, z.object({ templateId: z.string() }))).templateId),
);
