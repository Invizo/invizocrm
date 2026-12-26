import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { getT } from "@/lib/i18n/server";
import { requireSupportMember } from "@/lib/support/access";
import { BULK_MAX, BulkError, bulkUpdate, type BulkAction } from "@/lib/support/bulk";
import { getWebsites } from "@/lib/support/websites";

const Body = z.object({
  ids: z.array(z.string().min(1).max(60)).min(1).max(BULK_MAX),
  change: z.discriminatedUnion("action", [
    z.object({ action: z.literal("solve") }),
    z.object({ action: z.literal("reopen") }),
    z.object({
      action: z.literal("assign"),
      assigneeId: z.union([z.literal("me"), z.string().min(1).max(60), z.null()]),
      confirmOverCapacity: z.boolean().optional(),
    }),
    z.object({ action: z.literal("tag"), tag: z.string().min(1).max(32) }),
    z.object({ action: z.literal("snooze"), until: z.string().datetime({ offset: true }) }),
  ]),
});

/** One action on up to 100 conversations: each is checked against the member's permissions, the rest are reported as skipped. */
export async function POST(req: NextRequest) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const raw = (await readJson(req).catch(() => null)) as { ids?: unknown } | null;
  if (Array.isArray(raw?.ids) && raw.ids.length > BULK_MAX)
    return NextResponse.json({ error: (await getT("support"))("apiBulkMax", { max: BULK_MAX }) }, { status: 400 });
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  const { change } = parsed.data;
  const action: BulkAction =
    change.action === "assign"
      ? { ...change, assigneeId: change.assigneeId === "me" ? access.userId : change.assigneeId }
      : change.action === "snooze"
        ? { action: "snooze", until: new Date(change.until) }
        : change;
  const websiteIds = (await getWebsites(access.workspaceId)).map((website) => website.id);
  try {
    return NextResponse.json(
      await bulkUpdate({
        workspaceId: access.workspaceId,
        websiteIds,
        userId: access.userId,
        permissions: access.permissions,
        ids: parsed.data.ids,
        action,
      }),
    );
  } catch (error) {
    if (error instanceof BulkError) return NextResponse.json({ error: error.message, ...error.extra }, { status: error.status });
    throw error;
  }
}
