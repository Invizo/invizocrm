import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { HelpConflictError, createCollection } from "@/lib/support/help";
import { requireSupportAccess } from "@/lib/support/access";

const Body = z.object({ websiteId: z.number().int().positive(), title: z.string().trim().min(1).max(80) });

export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId, "editHelp");
  if (access.error) return access.error;
  try {
    const collection = await createCollection(access.tenant, { title: parsed.data.title });
    return NextResponse.json({ id: collection.id }, { status: 201 });
  } catch (error) {
    if (error instanceof HelpConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
