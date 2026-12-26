import { requireSettings } from "@/lib/access/require";
import { api } from "@/lib/http/api";
import { ApiError } from "@/lib/http/errors";
import { MOST_UPLOAD, takeUpload } from "@/lib/listings/sources";

/** The file itself is the body. */
export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  requireSettings(context, "workspace");
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > MOST_UPLOAD) throw new ApiError(413, "too_large", "The file is too large.");
    parts.push(part);
  }
  await takeUpload(context, params.id, new Uint8Array(Buffer.concat(parts)));
});
