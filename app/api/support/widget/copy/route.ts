import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { getT } from "@/lib/i18n/server";
import { z } from "zod";
import { requireSupportAccess } from "@/lib/support/access";
import { copyWidgetSettings } from "@/lib/support/widget-admin";

export async function POST(req: NextRequest) {
  const t = await getT("supportAdmin");
  const body = z
    .object({ websiteId: z.number().int().positive(), fromWebsiteId: z.number().int().positive() })
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editWidget");
  if (access.error) return access.error;
  const copied = await copyWidgetSettings(access.tenant, body.data.fromWebsiteId);
  return copied ? NextResponse.json({ ok: true }) : NextResponse.json({ error: t("widgetCopyNone") }, { status: 404 });
}
