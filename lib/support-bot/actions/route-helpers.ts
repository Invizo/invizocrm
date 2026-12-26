import { NextResponse } from "next/server";
import { requireSupportAccess } from "@/lib/support/access";
import { ActionError } from "@/lib/support-bot/actions/manage";

/** A member who may edit the chatbot of this website. */
export const actionAccess = (websiteId: unknown) => requireSupportAccess(websiteId, "editBot");

export function actionErrorResponse(error: unknown) {
  if (error instanceof ActionError)
    return NextResponse.json({ error: error.message, field: error.field }, { status: error.status });
  throw error;
}

export const NO_STORE = { "Cache-Control": "no-store" } as const;
