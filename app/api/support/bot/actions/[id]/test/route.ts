import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { defaultCallDeps } from "@/lib/support-bot/actions/call";
import { testAction } from "@/lib/support-bot/actions/manage";
import { actionAccess, actionErrorResponse, NO_STORE } from "@/lib/support-bot/actions/route-helpers";

const body = z.object({
  websiteId: z.number().int().positive(),
  values: z
    .array(z.object({ name: z.string().max(40), value: z.string().max(500) }))
    .max(6)
    .default([]),
});

/** Sends a request marked as a test with sample values and returns what the receiver answered. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await actionAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  try {
    return NextResponse.json(await testAction(access.tenant, (await params).id, parsed.data.values, defaultCallDeps), {
      headers: NO_STORE,
    });
  } catch (error) {
    return actionErrorResponse(error);
  }
}
