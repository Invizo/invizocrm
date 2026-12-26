import { api } from "@/lib/http/api";
import { countWaiting, listEnquiries, mayReview } from "@/lib/intake/review";

/** `show=count` is the notice above the leads; somebody who may not review sees none. */
export const GET = api(async ({ request, context }) => {
  const show = new URL(request.url).searchParams.get("show");
  if (show === "count") return { waiting: mayReview(context.access) ? await countWaiting(context.workspaceId) : 0 };
  return listEnquiries(context, show === "done" ? "done" : "waiting");
});
