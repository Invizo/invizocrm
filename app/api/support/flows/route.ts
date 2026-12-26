import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { flowResponse } from "@/lib/support-flows/http";
import { createFlow } from "@/lib/support-flows/store";

export async function POST(req: NextRequest) {
  const body = z
    .object({ websiteId: z.number().int().positive(), name: z.string().max(200) })
    .safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Give the flow a name." }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editBot");
  if (access.error) return access.error;
  return flowResponse(() => createFlow(access.tenant, body.data.name), 201);
}
