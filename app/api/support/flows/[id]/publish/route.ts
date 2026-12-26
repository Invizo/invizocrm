import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { flowResponse } from "@/lib/support-flows/http";
import { publishFlow } from "@/lib/support-flows/store";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const body = z.object({ websiteId: z.number().int().positive() }).safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editBot");
  if (access.error) return access.error;
  const { id } = await params;
  return flowResponse(() => publishFlow(access.tenant, id));
}
