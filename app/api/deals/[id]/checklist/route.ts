import { readChecklist, startChecklist } from "@/lib/deals/checklist";
import { api } from "@/lib/http/api";

export const GET = api<{ id: string }>(async ({ context, params }) => readChecklist(context, params.id));

export const POST = api<{ id: string }>(async ({ context, params }) => {
  await startChecklist(context, params.id);
});
