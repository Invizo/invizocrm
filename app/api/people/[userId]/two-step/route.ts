import { requireSettings } from "@/lib/access/require";
import { api } from "@/lib/http/api";
import { turnOffTwoStep } from "@/lib/workspace/people";

export const DELETE = api<{ userId: string }>(async ({ context, params }) => {
  requireSettings(context, "people");
  await turnOffTwoStep(context, params.userId);
});
