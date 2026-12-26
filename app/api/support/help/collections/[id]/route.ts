import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { HelpConflictError, HelpNotFoundError, deleteCollection, updateCollection } from "@/lib/support/help";
import { requireSupportAccess } from "@/lib/support/access";
import { getT } from "@/lib/i18n/server";

const Body = z.object({ websiteId: z.number().int().positive(), title: z.string().trim().min(1).max(80) });

async function failed(error: unknown) {
  if (error instanceof HelpNotFoundError)
    return NextResponse.json({ error: (await getT("supportAdmin"))("helpApiCollectionGone") }, { status: 404 });
  if (error instanceof HelpConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
  throw error;
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId, "editHelp");
  if (access.error) return access.error;
  try {
    await updateCollection(access.tenant, (await params).id, { title: parsed.data.title });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return await failed(error);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportAccess(req.nextUrl.searchParams.get("websiteId"), "editHelp");
  if (access.error) return access.error;
  try {
    await deleteCollection(access.tenant, (await params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return await failed(error);
  }
}
