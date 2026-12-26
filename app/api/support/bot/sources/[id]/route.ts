import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { enqueueUrlRead, ReadQueueFullError } from "@/lib/support-bot/queue";
import { deleteSource, setSharedSourceOff, setSourceShared, SourceError } from "@/lib/support-bot/sources";
import { readUrlSource } from "@/lib/support-bot/url-source";
import { getT } from "@/lib/i18n/server";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const access = await requireSupportAccess(req.nextUrl.searchParams.get("websiteId"), "editBotSources");
  if (access.error) return access.error;
  try {
    await deleteSource(access.tenant, (await params).id);
  } catch (error) {
    if (error instanceof SourceError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
  return NextResponse.json({ ok: true });
}

/** Re-read a URL source now. The queue is used when Redis is up; otherwise the read runs in the request. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const access = await requireSupportAccess(req.nextUrl.searchParams.get("websiteId"), "editBotSources");
  if (access.error) return access.error;
  const { id } = await params;
  try {
    await enqueueUrlRead({ ...access.tenant, sourceId: id });
  } catch (error) {
    if (error instanceof ReadQueueFullError) return NextResponse.json({ error: error.message }, { status: 429 });
    const result = await readUrlSource(access.tenant, id).catch((error) =>
      error instanceof SourceError ? null : Promise.reject(error),
    );
    if (!result) return NextResponse.json({ error: (await getT("supportAdmin"))("botApiSourceNotFound") }, { status: 404 });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });
  }
  return NextResponse.json({ ok: true });
}

/** The owner shares or unshares; another website turns a shared source off or on for itself. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const body = z
    .object({ websiteId: z.number().int().positive(), shared: z.boolean().optional(), off: z.boolean().optional() })
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editBotSources");
  if (access.error) return access.error;
  const { id } = await params;
  try {
    if (body.data.shared !== undefined) await setSourceShared(access.tenant, id, body.data.shared);
    if (body.data.off !== undefined) await setSharedSourceOff(access.tenant, id, body.data.off);
  } catch (error) {
    if (error instanceof SourceError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
  return NextResponse.json({ ok: true });
}
