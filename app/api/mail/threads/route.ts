import { api } from "@/lib/http/api";
import { invalid } from "@/lib/http/errors";
import { listThreads, threadsInput } from "@/lib/mailbox/read";

export const GET = api(({ request, context }) => {
  const input = threadsInput.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!input.success) throw invalid("This list cannot be shown.");
  return listThreads(context, input.data);
});
