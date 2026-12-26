import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { rotateIdentitySecret } from "@/lib/support/widget";

/** Creates or replaces the identity secret. The response is the only time the plain value leaves the server. */
export async function POST(req: NextRequest) {
  const body = z.object({ websiteId: z.number().int().positive() }).safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editWidget");
  if (access.error) return access.error;
  return NextResponse.json({ secret: await rotateIdentitySecret(access.tenant) }, { headers: { "Cache-Control": "no-store" } });
}
