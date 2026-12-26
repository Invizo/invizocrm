import { NextResponse } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { markMentionRead, unreadMentions } from "@/lib/support/mentions";

export async function GET() {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  return NextResponse.json({ mentions: await unreadMentions(access.userId, access.workspaceId) });
}

export async function POST(req: Request) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const body = z.object({ id: z.string().min(1).max(60) }).safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  await markMentionRead(access.workspaceId, access.userId, body.data.id);
  return NextResponse.json({ ok: true });
}
