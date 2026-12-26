import { api } from "@/lib/http/api";
import { workspaceTx } from "@/lib/db";
import { searchMail } from "@/lib/mailbox/on-records";
import { searchRecords } from "@/lib/search/records";

export const GET = api(async ({ request, context }) => {
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  const records = await searchRecords(context, query);
  const mail = query.length < 2 ? [] : await workspaceTx(context.workspaceId, (db) => searchMail(db, context, query, 5));
  return { results: [...records, ...mail] };
});
