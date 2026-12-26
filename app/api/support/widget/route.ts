import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { getT } from "@/lib/i18n/server";
import { z } from "zod";
import { requireSupportAccess } from "@/lib/support/access";
import { saveWidget, widgetSettingsSchema } from "@/lib/support/widget";

export async function PUT(req: NextRequest) {
  const t = await getT("supportAdmin");
  const body = z
    .object({ websiteId: z.number().int().positive() })
    .extend(widgetSettingsSchema.shape)
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success)
    return NextResponse.json({ error: body.error.issues[0]?.message ?? t("widgetCheckSettings") }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editWidget");
  if (access.error) return access.error;
  // saveWidget parses again with the settings schema, which drops websiteId.
  await saveWidget(access.tenant, body.data);
  return NextResponse.json({ ok: true });
}
