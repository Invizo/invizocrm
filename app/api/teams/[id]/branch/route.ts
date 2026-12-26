import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { branchInput, endBranch, saveBranch } from "@/lib/workspace/branches";

export const PUT = api<{ id: string }>(async ({ request, context, params }) => {
  requireSettings(context, "people");
  await saveBranch(context, params.id, await readBody(request, branchInput));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  requireSettings(context, "people");
  await endBranch(context, params.id);
});
