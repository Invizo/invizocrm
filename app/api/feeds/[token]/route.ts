import { ApiError } from "@/lib/http/errors";
import { collectFeed } from "@/lib/listings/outgoing";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";

const NONE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };

/** Collected by a portal or website without a sign-in: the long address is the key. */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const token = (await params).token.replace(/\.(json|xml|csv)$/, "");
  try {
    await limitUse(`feed:${callerAddress(request)}`, 60, 600);
    const file = await collectFeed(token);
    if (!file) return new Response("This feed does not exist.", { status: 404, headers: NONE });
    return new Response(file.body, { headers: { ...NONE, "Content-Type": file.type, "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    if (error instanceof ApiError) return new Response(error.message, { status: error.status, headers: NONE });
    console.error("[feeds] could not be written", error instanceof Error ? error.name : "");
    return new Response("Try again later.", { status: 500, headers: NONE });
  }
}
