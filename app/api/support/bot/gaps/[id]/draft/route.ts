import { NextResponse, type NextRequest } from "next/server";
import { requireSupportAccess } from "@/lib/support/access";
import { draftArticleFromGap } from "@/lib/support-bot/insights";
import { getT } from "@/lib/i18n/server";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportAccess(req.nextUrl.searchParams.get("websiteId"), "editHelp");
  if (access.error) return access.error;
  const draft = await draftArticleFromGap(access.tenant, (await params).id);
  if (!draft) return NextResponse.json({ error: (await getT("supportAdmin"))("botApiQuestionNotFound") }, { status: 404 });
  return NextResponse.json(draft);
}
