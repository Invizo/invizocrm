import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { beat } from "@/lib/support/presence";

export async function POST(req: NextRequest) {
  const parsed = z
    .object({ status: z.enum(["ONLINE", "BUSY", "AWAY"]).optional() })
    .safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const status = await beat(access.workspaceId, access.userId, new Date(), parsed.data.status);
  return NextResponse.json({ ok: true, status });
}
