import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { createAction, createActionSchema, listActions } from "@/lib/support-bot/actions/manage";
import { actionAccess, actionErrorResponse, NO_STORE } from "@/lib/support-bot/actions/route-helpers";

/** A website's custom actions. Addresses and secrets are never returned. */
export async function GET(req: NextRequest) {
  const access = await actionAccess(req.nextUrl.searchParams.get("websiteId"));
  if (access.error) return access.error;
  return NextResponse.json({ actions: await listActions(access.tenant) }, { headers: NO_STORE });
}

const body = createActionSchema.extend({ websiteId: z.number().int().positive() });

/** Adds an action. Its signing secret is in this response and nowhere else afterwards. */
export async function POST(req: NextRequest) {
  const parsed = body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body", field: parsed.error.issues[0]?.path[0] },
      { status: 400 },
    );
  const access = await actionAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  try {
    const { websiteId: _websiteId, ...input } = parsed.data;
    return NextResponse.json(await createAction(access.tenant, input), { status: 201, headers: NO_STORE });
  } catch (error) {
    return actionErrorResponse(error);
  }
}
