import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { HelpConflictError, HelpNotFoundError, deleteArticle, setArticleStatus, updateArticle } from "@/lib/support/help";
import { requireSupportAccess } from "@/lib/support/access";
import { getT } from "@/lib/i18n/server";

const Body = z.object({
  websiteId: z.number().int().positive(),
  title: z.string().trim().min(1).max(160).optional(),
  body: z.string().max(60_000).optional(),
  collectionId: z.string().max(60).nullable().optional(),
  botEnabled: z.boolean().optional(),
  status: z.enum(["DRAFT", "PUBLISHED"]).optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId, "editHelp");
  if (access.error) return access.error;
  const { id } = await params;
  const { status, title, body, collectionId, botEnabled } = parsed.data;
  const fields = { title, body, collectionId, botEnabled };
  try {
    // Unpublishing goes first: it must work on an article that could not be saved while published.
    if (status === "DRAFT") await setArticleStatus(access.tenant, id, status);
    if (Object.values(fields).some((value) => value !== undefined)) await updateArticle(access.tenant, id, fields);
    if (status === "PUBLISHED") await setArticleStatus(access.tenant, id, status);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof HelpNotFoundError)
      return NextResponse.json({ error: (await getT("supportAdmin"))("helpApiNotFound") }, { status: 404 });
    if (error instanceof HelpConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    throw error;
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportAccess(req.nextUrl.searchParams.get("websiteId"), "editHelp");
  if (access.error) return access.error;
  try {
    await deleteArticle(access.tenant, (await params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof HelpNotFoundError)
      return NextResponse.json({ error: (await getT("supportAdmin"))("helpApiNotFound") }, { status: 404 });
    throw error;
  }
}
