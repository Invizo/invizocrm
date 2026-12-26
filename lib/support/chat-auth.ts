import { NextResponse } from "next/server";
import { ChatError } from "@/lib/support/chat";

export const CHAT_STATUS: Record<ChatError["code"], number> = {
  rate_limited: 429,
  too_long: 413,
  empty: 400,
  not_found: 404,
  email_required: 422,
  invalid_email: 422,
  invalid_phone: 422,
  invalid_contact: 422,
  flow_changed: 409,
};

export function chatErrorResponse(error: unknown) {
  if (!(error instanceof ChatError)) throw error;
  return NextResponse.json(
    { error: error.message, code: error.code },
    {
      status: CHAT_STATUS[error.code],
      headers: error.retryAfterSeconds ? { "Retry-After": String(error.retryAfterSeconds) } : undefined,
    },
  );
}
