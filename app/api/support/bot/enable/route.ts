import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { BotSetupError, setEnabled } from "@/lib/support-bot/profile";

export async function PUT(req: NextRequest) {
  const body = z
    .object({ websiteId: z.number().int().positive(), enabled: z.boolean() })
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editBot");
  if (access.error) return access.error;
  try {
    await setEnabled(access.tenant, body.data.enabled);
  } catch (error) {
    if (error instanceof BotSetupError) return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    throw error;
  }
  return NextResponse.json({ ok: true });
}
