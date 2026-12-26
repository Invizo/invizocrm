import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { workspaceDb } from "@/lib/db";
import { WebsiteError, setResponsible } from "@/lib/support/websites";

const Body = z.object({ userIds: z.array(z.string().min(1).max(60)).max(200) });

/** Who is responsible for a website. Every support member may read it. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const websiteId = Number((await params).id);
  const website = Number.isInteger(websiteId)
    ? await workspaceDb(access.workspaceId).website.findFirst({
        where: { id: websiteId, workspaceId: access.workspaceId },
        select: { id: true },
      })
    : null;
  if (!website) return NextResponse.json({ error: "This website was not found." }, { status: 404 });
  const rows = await workspaceDb(access.workspaceId).supportWebsiteMember.findMany({
    where: { workspaceId: access.workspaceId, websiteId },
    select: { userId: true },
  });
  return NextResponse.json({ userIds: rows.map((row) => row.userId) });
}

/** Replaces the members responsible for a website. It takes effect for the next conversation that is assigned. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportMember("manageWebsites");
  if (access.error) return access.error;
  const websiteId = Number((await params).id);
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!Number.isInteger(websiteId)) return NextResponse.json({ error: "This website was not found." }, { status: 404 });
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  try {
    const saved = await setResponsible(access.workspaceId, websiteId, parsed.data.userIds);
    if (!saved) return NextResponse.json({ error: "One of those people is not on your team." }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof WebsiteError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
