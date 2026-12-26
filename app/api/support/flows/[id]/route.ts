import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { flowResponse } from "@/lib/support-flows/http";
import { deleteFlow, moveFlow, saveFlow } from "@/lib/support-flows/store";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const body = z
    .object({
      websiteId: z.number().int().positive(),
      name: z.string().max(200).optional(),
      draft: z.unknown().optional(),
      enabled: z.boolean().optional(),
      move: z.enum(["up", "down"]).optional(),
    })
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editBot");
  if (access.error) return access.error;
  const { name, draft, enabled, move } = body.data;
  const { id } = await params;
  if (move) return flowResponse(() => moveFlow(access.tenant, id, move === "up" ? -1 : 1));
  return flowResponse(() => saveFlow(access.tenant, id, { name, draft, enabled }));
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const access = await requireSupportAccess(Number(req.nextUrl.searchParams.get("websiteId")), "editBot");
  if (access.error) return access.error;
  const { id } = await params;
  return flowResponse(() => deleteFlow(access.tenant, id));
}
