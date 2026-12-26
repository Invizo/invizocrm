import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { WebsiteError, websiteNameSchema, renameWebsite, setArchived } from "@/lib/support/websites";

const Body = z
  .object({ name: websiteNameSchema.optional(), archived: z.boolean().optional() })
  .refine((body) => body.name !== undefined || body.archived !== undefined, "Nothing to change");

const STATUS = { name_taken: 409, not_found: 404 } as const;

/** Renames a website, archives it, or brings it back. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportMember("manageWebsites");
  if (access.error) return access.error;
  const websiteId = Number((await params).id);
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!Number.isInteger(websiteId) || !parsed.success)
    return NextResponse.json(
      { error: parsed.success ? "This website was not found." : (parsed.error.issues[0]?.message ?? "Invalid body") },
      { status: parsed.success ? 404 : 400 },
    );
  try {
    if (parsed.data.name !== undefined) await renameWebsite(access.workspaceId, websiteId, parsed.data.name);
    if (parsed.data.archived !== undefined) await setArchived(access.workspaceId, websiteId, parsed.data.archived);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof WebsiteError) return NextResponse.json({ error: error.message }, { status: STATUS[error.code] });
    throw error;
  }
}
