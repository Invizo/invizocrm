import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { HelpNotFoundError, createArticle, suggestArticles } from "@/lib/support/help";
import { requireSupportAccess } from "@/lib/support/access";
import { getT } from "@/lib/i18n/server";

const Body = z.object({
  websiteId: z.number().int().positive(),
  title: z.string().trim().min(1).max(160),
  body: z.string().max(60_000).default(""),
  collectionId: z.string().max(60).nullable().optional(),
  botEnabled: z.boolean().optional(),
});

/** Article search for an agent answering a conversation. Not logged, so it never counts as a search with no result. */
export async function GET(req: NextRequest) {
  const access = await requireSupportAccess(req.nextUrl.searchParams.get("websiteId"));
  if (access.error) return access.error;
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 200);
  const hits = q ? await suggestArticles(access.tenant, q, { limit: 6 }) : [];
  return NextResponse.json({ hits: hits.map((hit) => ({ id: hit.id, title: hit.title, slug: hit.slug })) });
}

export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId, "editHelp");
  if (access.error) return access.error;
  try {
    const { title, body, collectionId, botEnabled } = parsed.data;
    const article = await createArticle(access.tenant, { title, body, collectionId, botEnabled });
    return NextResponse.json({ id: article.id }, { status: 201 });
  } catch (error) {
    if (error instanceof HelpNotFoundError)
      return NextResponse.json({ error: (await getT("supportAdmin"))("helpApiCollectionNotFound") }, { status: 404 });
    throw error;
  }
}
