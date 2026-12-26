import { takeChannelNotice } from "@/lib/channels/notices";
import { readNotice } from "@/lib/http/body";

const MOST_BYTES = 512 * 1024;

/** Messages and delivery notices of the messaging provider. They come from outside without a sign-in, so the signature decides. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const raw = await readNotice(request, MOST_BYTES);
  if (raw === null) return new Response(null, { status: 413 });
  try {
    const taken = await takeChannelNotice((await params).token, raw, request.headers);
    return new Response(null, { status: taken ? 200 : 401 });
  } catch (error) {
    if (error instanceof SyntaxError) return new Response(null, { status: 400 });
    console.error("[channels] a notice could not be stored", error instanceof Error ? error.name : "");
    // Any other answer than a success is asked for again by the regular check.
    return new Response(null, { status: 500 });
  }
}
