import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { getT } from "@/lib/i18n/server";
import { z } from "zod";
import { requireSupportAccess } from "@/lib/support/access";
import { checkInstallation } from "@/lib/support/install-check";
import { createLimiter } from "@/lib/support/rate-limit";
import { ensureWidget } from "@/lib/support/widget";

// Each check makes this server fetch a page, so one website gets a small budget.
const limiter = createLimiter({ limit: 10, windowMs: 60_000 });

export async function POST(req: NextRequest) {
  const t = await getT("supportAdmin");
  const body = z
    .object({ websiteId: z.number().int().positive(), url: z.string().trim().min(4).max(500) })
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: t("widgetCheckAddress") }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editWidget");
  if (access.error) return access.error;
  if (!limiter.take(`check:${access.tenant.websiteId}`))
    return NextResponse.json({ error: t("widgetCheckLimit") }, { status: 429 });
  const widget = await ensureWidget(access.tenant);
  return NextResponse.json(await checkInstallation(body.data.url, { key: widget.key, allowedDomains: widget.allowedDomains }));
}
