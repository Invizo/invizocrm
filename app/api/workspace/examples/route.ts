import { requireSettings } from "@/lib/access/require";
import { api } from "@/lib/http/api";
import { addExamples, removeExamples } from "@/lib/workspace/examples";

export const POST = api(async ({ context }) => {
  requireSettings(context, "workspace");
  return { added: await addExamples(context) };
});

export const DELETE = api(async ({ context }) => {
  requireSettings(context, "workspace");
  return removeExamples(context);
});
