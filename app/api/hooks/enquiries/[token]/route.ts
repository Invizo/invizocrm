import { takeMail } from "@/lib/intake/connections";
import { capped } from "@/lib/http/body";
import { ApiError } from "@/lib/http/errors";
import { MOST_MAIL_BYTES } from "@/lib/mailbox/imap";

/** The names under which email services send the whole message. */
const FIELDS = ["email", "body-mime", "message", "raw"];

async function rawMail(request: Request): Promise<Buffer | null> {
  const type = request.headers.get("content-type") ?? "";
  if (/form/.test(type)) {
    const form = await request.formData();
    const value = FIELDS.map((name) => form.get(name)).find(Boolean);
    if (!value) return null;
    return typeof value === "string" ? Buffer.from(value) : Buffer.from(await value.arrayBuffer());
  }
  const body = Buffer.from(await request.arrayBuffer());
  if (!type.includes("json")) return body.length ? body : null;
  const raw = (JSON.parse(body.toString("utf8")) as { raw?: unknown } | null)?.raw;
  return typeof raw === "string" ? Buffer.from(raw) : null;
}

/** Whole emails, passed on by an email service. The address itself is the secret. It only stores and answers. */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  try {
    const raw = await rawMail(capped(request, MOST_MAIL_BYTES));
    if (!raw) return new Response(null, { status: 400 });
    if (raw.length > MOST_MAIL_BYTES) return new Response(null, { status: 413 });
    return new Response(null, { status: (await takeMail((await params).token, raw)) ? 204 : 401 });
  } catch (error) {
    if (error instanceof ApiError) return new Response(null, { status: error.status });
    if (error instanceof SyntaxError) return new Response(null, { status: 400 });
    console.error("[intake] an enquiry could not be stored", error instanceof Error ? error.name : "");
    return new Response(null, { status: 500 });
  }
}
