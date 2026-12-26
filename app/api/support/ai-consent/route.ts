import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { setAiConsent } from "@/lib/ai/providers";
import { readJson } from "@/lib/http/body";
import { forbidden, requireSupportMember } from "@/lib/support/access";

/** One switch for the whole workspace. What visitors write goes to an AI provider only while it is on, so only an admin sets it. */
export async function PUT(req: NextRequest) {
  const body = z.object({ allowed: z.boolean() }).safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportMember();
  if (access.error) return access.error;
  if (!access.isAdmin) return forbidden("Only an admin can allow AI providers.");
  await setAiConsent(access.workspaceId, access.userId, body.data.allowed);
  return NextResponse.json({ ok: true });
}
