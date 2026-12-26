import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { deleteAction, updateAction, updateActionSchema } from "@/lib/support-bot/actions/manage";
import { actionAccess, actionErrorResponse, NO_STORE } from "@/lib/support-bot/actions/route-helpers";

const body = updateActionSchema.extend({ websiteId: z.number().int().positive() });

/** Edits an action. Turning one on again needs the plan; turning it off never does. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body", field: parsed.error.issues[0]?.path[0] },
      { status: 400 },
    );
  const { websiteId, ...input } = parsed.data;
  const access = await actionAccess(websiteId);
  if (access.error) return access.error;
  try {
    return NextResponse.json({ action: await updateAction(access.tenant, (await params).id, input) }, { headers: NO_STORE });
  } catch (error) {
    return actionErrorResponse(error);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await actionAccess(req.nextUrl.searchParams.get("websiteId"));
  if (access.error) return access.error;
  try {
    await deleteAction(access.tenant, (await params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return actionErrorResponse(error);
  }
}
