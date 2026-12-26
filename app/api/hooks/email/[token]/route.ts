import { takeMailNotice } from "@/lib/mail/notices";
import { readNotice } from "@/lib/http/body";

const MOST_BYTES = 256 * 1024;

/** Notices of the email service. They come from outside without a sign-in, so the signature decides. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const raw = await readNotice(request, MOST_BYTES);
  if (raw === null) return new Response(null, { status: 413 });
  try {
    const taken = await takeMailNotice((await params).token, raw, request.headers);
    return new Response(null, { status: taken ? 204 : 401 });
  } catch (error) {
    if (error instanceof SyntaxError) return new Response(null, { status: 400 });
    console.error("[mail] a notice could not be stored", error instanceof Error ? error.name : "");
    return new Response(null, { status: 500 });
  }
}
