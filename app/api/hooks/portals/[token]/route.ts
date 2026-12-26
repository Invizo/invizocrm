import { takePortal } from "@/lib/intake/connections";
import { readNotice } from "@/lib/http/body";

const MOST_BYTES = 1024 * 1024;

/** Enquiries a portal sends as data (docs/enquiries.md). The address itself is the secret. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  try {
    const text = await readNotice(request, MOST_BYTES);
    if (text === null) return new Response(null, { status: 413 });
    const taken = await takePortal((await params).token, JSON.parse(text));
    return new Response(null, { status: taken ? 204 : 401 });
  } catch (error) {
    if (error instanceof SyntaxError) return new Response(null, { status: 400 });
    console.error("[intake] an enquiry could not be stored", error instanceof Error ? error.name : "");
    return new Response(null, { status: 500 });
  }
}
