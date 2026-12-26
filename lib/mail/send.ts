import { randomUUID } from "node:crypto";
import { workspaceDb } from "@/lib/db";
import { sendByResend } from "@/lib/mail/resend";
import { sendBySmtp, type SmtpServer } from "@/lib/mail/smtp";
import { sendByToSend } from "@/lib/mail/tosend";
import { MailError, type Mail, type MailFrom, type SentMail } from "@/lib/mail/types";
import { readSecret } from "@/lib/security/encrypt";
import { settings } from "@/lib/settings/env";

export type { Mail, MailFile } from "@/lib/mail/types";

export const MAIL_SECRET = "mail-service";

export type ReadyService = { from: MailFrom } & (
  { kind: "tosend" | "resend"; key: string } | { kind: "smtp"; server: SmtpServer }
);
type Stored = {
  kind: string;
  fromName: string;
  fromEmail: string;
  secret: string | null;
  host: string | null;
  port: number | null;
  security: string | null;
  userName: string | null;
};

/** The saved choice with its secret readable. */
export function readyService(row: Stored): ReadyService {
  const from = { name: row.fromName, email: row.fromEmail };
  const secret = readSecret(row.secret, MAIL_SECRET);
  if (row.secret && secret === null)
    throw new MailError("key", "The saved key cannot be read any more. Enter it again in the email settings.");
  if (row.kind === "smtp")
    return {
      ...{ kind: "smtp", from },
      server: {
        host: row.host ?? "",
        port: row.port ?? 587,
        security: row.security === "tls" ? "tls" : "starttls",
        user: row.userName,
        password: secret,
      },
    };
  return { kind: row.kind === "resend" ? "resend" : "tosend", from, key: secret ?? "" };
}

/** The service an admin chose, or null while the server setting is used. */
export async function chosenService(workspaceId: string): Promise<ReadyService | null> {
  const row = await workspaceDb(workspaceId).mailService.findFirst({ where: { workspaceId, active: true } });
  return row && readyService(row);
}

export async function sendThrough(service: ReadyService | null, mail: Mail, key: string): Promise<SentMail> {
  // The demo shows an email as sent and never hands it to anybody.
  if (settings().DEMO_MODE) return { providerId: `demo-${key}` };
  if (!service) return sendBySmtp({ url: settings().SMTP_URL }, settings().MAIL_FROM, mail);
  if (service.kind === "smtp") return sendBySmtp(service.server, service.from, mail);
  const send = service.kind === "resend" ? sendByResend : sendByToSend;
  return send({ key: service.key }, service.from, mail, key);
}

/** Who the workspace's email comes from. */
export async function senderOf(workspaceId: string): Promise<MailFrom> {
  const row = await workspaceDb(workspaceId).mailService.findFirst({ where: { workspaceId, active: true } });
  if (row) return { name: row.fromName, email: row.fromEmail };
  const [, name, email] = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(settings().MAIL_FROM) ?? [];
  return { name: name ?? "", email: email ?? settings().MAIL_FROM };
}

/**
 * Sends one email now and throws when it was refused, so the caller can say so. Only for email that must not wait in
 * the outbox: sign-in codes and links, which carry a secret. Without a workspace the server setting is used.
 * Everything else goes through `queueMail` in lib/outbox.
 */
export async function sendMail(mail: Mail, workspaceId?: string): Promise<void> {
  await sendThrough(workspaceId ? await chosenService(workspaceId) : null, mail, randomUUID());
}
