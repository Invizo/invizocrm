import { createHmac, timingSafeEqual } from "node:crypto";
import { askService, base64Of, domainOf, fromLine, MailError, type Mail, type MailFrom, type SentMail } from "@/lib/mail/types";
import type { MailNotice } from "@/lib/mail/tosend";

/** Resend. Facts read from resend.com/docs on 2026-12-25; they stand in design D12. */
const API = "https://api.resend.com";
const MOST_ENCODED = 40 * 1024 * 1024;
const NOTICE_AGE_S = 5 * 60;
type Access = { key: string; fetch?: typeof fetch };
type Answer = { status: number; body: Record<string, unknown>; retryAfter?: number };

function refusal({ status, body, retryAfter }: Answer, from: MailFrom): MailError {
  const name = String(body.name ?? body.type ?? "");
  const text = typeof body.message === "string" ? body.message.slice(0, 300) : "";
  if (status === 429 && /(daily|monthly)_quota_exceeded/.test(name))
    return new MailError("credit", "The email quota at Resend is used up.");
  if (status === 409 || status === 429 || status >= 500)
    return new MailError("busy", "Resend asks to try again later.", retryAfter);
  if (/domain is not verified|verify a domain/i.test(text))
    return new MailError("sender", `${domainOf(from.email)} is not verified at Resend. Verify it at resend.com/domains.`);
  if (status === 401 || status === 403 || /api key/i.test(text)) return new MailError("key", "Resend does not accept this key.");
  return new MailError("message", `Resend refused the email. ${text}`.trim());
}

export async function sendByResend(access: Access, from: MailFrom, mail: Mail, key: string): Promise<SentMail> {
  const attachments = (mail.attachments ?? []).map((file) => ({
    ...{ filename: file.filename, content: base64Of(file), content_type: file.contentType },
  }));
  if (attachments.reduce((sum, file) => sum + file.content.length, 0) > MOST_ENCODED)
    throw new MailError("message", "The files are larger than Resend accepts, which is 40 MB after encoding.");
  const answer = await askService(`${API}/emails`, {
    ...{ method: "POST", key: access.key, fetch: access.fetch, headers: { "idempotency-key": key } },
    body: {
      from: fromLine(from),
      to: [mail.to],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      ...(mail.replyTo && { reply_to: mail.replyTo }),
      ...(mail.headers && { headers: mail.headers }),
      ...(attachments.length && { attachments }),
    },
  });
  if (answer.status >= 300) throw refusal(answer, from);
  return { providerId: typeof answer.body.id === "string" ? answer.body.id : null };
}

/**
 * Whether the key works and the sender's domain is verified. A key that may only send cannot list domains: then the
 * answer is false, and the test email is the check.
 */
export async function checkResend(access: Access, from: MailFrom): Promise<boolean> {
  const wanted = domainOf(from.email);
  let after = "";
  for (let page = 0; page < 20; page += 1) {
    const answer = await askService(`${API}/domains?limit=100${after && `&after=${after}`}`, { method: "GET", ...access });
    if (answer.status === 401 && answer.body.name === "restricted_api_key") return false;
    if (answer.status >= 300) throw refusal(answer, from);
    const domains = (Array.isArray(answer.body.data) ? answer.body.data : []) as { id: string; name: string; status: string }[];
    const found = domains.find((domain) => domain.name.toLowerCase() === wanted);
    if (found?.status === "verified") return true;
    if (found || !answer.body.has_more || !domains.length) break;
    after = encodeURIComponent(domains.at(-1)!.id);
  }
  throw new MailError("sender", `${wanted} is not verified at Resend. Verify it at resend.com/domains, then try again.`);
}

/** The notice, null when it is of no interest, or false when the signature or its time is wrong. */
export function readResendNotice(raw: string, headers: Headers, secret: string, now = Date.now()): MailNotice | null | false {
  const [id, time] = [headers.get("svix-id") ?? "", headers.get("svix-timestamp") ?? ""];
  if (!id || !(Math.abs(now / 1000 - Number(time)) <= NOTICE_AGE_S)) return false;
  const right = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64"))
    .update(`${id}.${time}.${raw}`)
    .digest();
  const valid = (headers.get("svix-signature") ?? "").split(" ").some((entry) => {
    const given = Buffer.from(entry.replace(/^v1,/, ""), "base64");
    return entry.startsWith("v1,") && given.length === right.length && timingSafeEqual(given, right);
  });
  if (!valid) return false;
  const { type, data } = JSON.parse(raw) as { type?: string; data?: Record<string, unknown> };
  const address = Array.isArray(data?.to) ? String(data.to[0] ?? "").toLowerCase() : "";
  if (!data || !address) return null;
  const about = { address, providerId: typeof data.email_id === "string" ? data.email_id : null };
  if (type === "email.delivered") return { kind: "delivered", ...about };
  if (type === "email.complained") return { kind: "complaint", ...about };
  if (type === "email.bounced" && (data.bounce as { type?: string } | undefined)?.type === "Permanent")
    return { kind: "bounced", ...about };
  return null;
}
