import { createHmac, timingSafeEqual } from "node:crypto";
import { askService, base64Of, domainOf, MailError, type Mail, type MailFrom, type SentMail } from "@/lib/mail/types";

/** ToSend. Facts read from tosend.com/docs on 2026-12-25; they stand in design D12. */
const API = "https://api.tosend.com";
const MOST_BYTES = 10 * 1024 * 1024;
type Access = { key: string; fetch?: typeof fetch };
type Answer = { status: number; body: Record<string, unknown>; retryAfter?: number };

const said = (body: Record<string, unknown>) => (typeof body.message === "string" ? body.message.slice(0, 300) : "");

function refusal({ status, body, retryAfter }: Answer): MailError {
  const text = said(body);
  if (status === 401) return new MailError("key", "ToSend does not accept this key.");
  if (status === 402) return new MailError("credit", "The credit at ToSend is used up or a payment is due.");
  if (status === 403)
    return /credit|billing|payment|trial/i.test(text)
      ? new MailError("credit", "The credit at ToSend is used up or a payment is due.")
      : new MailError("key", `ToSend refuses this account or key. ${text}`.trim());
  if (status === 409 || status === 429 || status >= 500)
    return new MailError("busy", "ToSend asks to try again later.", retryAfter);
  return new MailError("message", `ToSend refused the email. ${text}`.trim());
}

export async function sendByToSend(access: Access, from: MailFrom, mail: Mail, key: string): Promise<SentMail> {
  const files = mail.attachments ?? [];
  if (files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) > MOST_BYTES)
    throw new MailError("message", "The files are larger than the 10 MB that ToSend accepts.");
  // Only the batch address knows an idempotency key, so one email goes there as a batch of one.
  const answer = await askService(`${API}/v2/emails/batch`, {
    ...{ method: "POST", key: access.key, fetch: access.fetch, headers: { "idempotency-key": key } },
    body: {
      emails: [
        {
          from,
          to: [{ email: mail.to }],
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          ...(mail.replyTo && { reply_to: { email: mail.replyTo } }),
          ...(mail.headers && { headers: mail.headers }),
          ...(files.length && {
            attachments: files.map((file) => ({ name: file.filename, type: file.contentType, content: base64Of(file) })),
          }),
        },
      ],
    },
  });
  if (answer.status !== 200 && answer.status !== 207) throw refusal(answer);
  const item = (Array.isArray(answer.body.results) ? answer.body.results[0] : null) as Record<string, unknown> | null;
  if (!item) throw new MailError("unknown", "ToSend answered without saying what became of the email.");
  if (item.status === "success") return { providerId: typeof item.message_id === "string" ? item.message_id : null };
  if (item.status === "spam")
    throw new MailError("address", "ToSend does not send to this address. It counts it as spam or disposable.");
  const text = said(item);
  if (/domain/i.test(text))
    throw new MailError("sender", `${domainOf(from.email)} is not verified at ToSend. Verify it under Domains at tosend.com.`);
  throw new MailError("message", `ToSend refused the email. ${text}`.trim());
}

/** Whether the key works and the sender's domain is verified. */
export async function checkToSend(access: Access, from: MailFrom): Promise<void> {
  const answer = await askService(`${API}/v2/info`, { method: "GET", ...access });
  if (answer.status !== 200) throw refusal(answer);
  const domains = (Array.isArray(answer.body.domains) ? answer.body.domains : []) as Record<string, unknown>[];
  const wanted = domainOf(from.email);
  const found = domains.find((domain) => String(domain.domain_name).toLowerCase() === wanted);
  if (found?.verification_status !== "verified")
    throw new MailError("sender", `${wanted} is not verified at ToSend. Verify it under Domains at tosend.com, then try again.`);
  const billing = answer.body.billing as { can_send?: unknown } | undefined;
  if (billing?.can_send === false)
    throw new MailError("credit", "ToSend says that this account cannot send now. Check its billing page.");
}

export type MailNotice = { kind: "bounced" | "complaint" | "delivered"; address: string; providerId: string | null };

/** The notice, null when it is of no interest, or false when the signature is wrong. */
export function readToSendNotice(raw: string, headers: Headers, secret: string): MailNotice | null | false {
  const given = Buffer.from((headers.get("x-tosend-signature") ?? "").replace(/^sha256=/, ""), "hex");
  const right = createHmac("sha256", secret).update(raw).digest();
  if (given.length !== right.length || !timingSafeEqual(given, right)) return false;
  const event = JSON.parse(raw) as { type?: string; test?: boolean; data?: Record<string, unknown> };
  const { type, data } = event;
  if (event.test || !data || typeof data.email !== "string") return null;
  const about = { address: data.email.toLowerCase(), providerId: typeof data.message_id === "string" ? data.message_id : null };
  if (type === "complaint") return { kind: "complaint", ...about };
  // A bounce that the sender caused says nothing about the address.
  if (type === "bounced" && data.is_hard_bounce === true && data.sender_fault !== true) return { kind: "bounced", ...about };
  return null;
}
