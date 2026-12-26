import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { updateWebsiteIdentity } from "@/lib/support/websites";

const Body = z
  .object({ name: z.string().max(200).optional(), slug: z.string().max(200).optional() })
  .refine((body) => body.name !== undefined || body.slug !== undefined, "Nothing to change");

/** Renames a website or changes its slug (add-domains-per-app D5). Same right as the rest of its support settings. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportAccess((await params).id, "editSettings");
  if (access.error) return access.error;
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
  const result = await updateWebsiteIdentity(access.tenant.workspaceId, access.tenant.websiteId, parsed.data);
  if (!result.ok) return NextResponse.json({ error: result.error, field: result.field }, { status: result.status });
  return NextResponse.json({ name: result.name, slug: result.slug });
}
