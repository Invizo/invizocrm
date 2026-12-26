import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, invalid } from "@/lib/http/errors";
import { forgetHealth } from "@/lib/integrations/health";
import { mailBody } from "@/lib/mail/layout";
import { checkResend } from "@/lib/mail/resend";
import { MAIL_SECRET, readyService, sendThrough } from "@/lib/mail/send";
import { checkSmtp } from "@/lib/mail/smtp";
import { checkToSend } from "@/lib/mail/tosend";
import { MailError } from "@/lib/mail/types";
import { wakeOutbox } from "@/lib/outbox/queue";
import { encrypt, readSecret, secretHint } from "@/lib/security/encrypt";
import { appAddress } from "@/lib/settings/address";
import { settings } from "@/lib/settings/env";

/**
 * Which service sends the workspace's email. A new choice is a draft first: the key is checked and a test email goes
 * to the admin. It takes over once the admin says that the email arrived, and until then nothing changes.
 */

type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "user">;

export const mailServiceInput = z
  .object({
    kind: z.enum(["tosend", "resend", "smtp"]),
    fromName: z.string().trim().min(1, "Enter a name.").max(100),
    fromEmail: z.email("Enter an email address.").max(200),
    /** Empty: the key saved before for the same service. */
    secret: z.string().trim().max(500).default(""),
    host: z.string().trim().max(253).default(""),
    port: z.number().int().min(1).max(65535).default(587),
    security: z.enum(["tls", "starttls"]).default("starttls"),
    userName: z.string().trim().max(200).default(""),
  })
  .refine((value) => value.kind !== "smtp" || value.host, { message: "Enter the mail server.", path: ["host"] });
export const hookSecretInput = z.object({ hookSecret: z.string().trim().min(8, "Enter the signing secret.").max(500) });

type Row = NonNullable<Awaited<ReturnType<typeof rowOf>>>;
const rowOf = (workspaceId: string, active: boolean) =>
  workspaceDb(workspaceId).mailService.findFirst({ where: { workspaceId, active } });

const subject = (by: By) => ({ type: "workspace", id: by.workspaceId, label: "Email service" });
/** What the history may keep: never the key. */
const facts = (row: Row | null) => (row ? `${row.kind}, ${row.fromEmail}` : "server setting");

const viewOf = (row: Row) => ({
  ...{ kind: row.kind as z.infer<typeof mailServiceInput>["kind"], fromName: row.fromName, fromEmail: row.fromEmail },
  ...{ secretHint: row.secretHint, host: row.host, port: row.port, security: row.security, userName: row.userName },
  since: row.activeAt?.toISOString() ?? null,
  notices:
    row.kind === "smtp"
      ? null
      : {
          address: appAddress(`/api/hooks/email/${row.hookToken}`),
          ready: Boolean(row.hookSecret),
          lastAt: row.lastNoticeAt?.toISOString() ?? null,
        },
});
export type MailServiceView = ReturnType<typeof viewOf>;

export async function readMailService(by: By) {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const [active, draft, workspace, held] = await Promise.all([
    rowOf(by.workspaceId, true),
    rowOf(by.workspaceId, false),
    db.workspace.findUniqueOrThrow({
      where: { id: by.workspaceId },
      select: { quietFrom: true, quietTo: true, timeZone: true },
    }),
    db.outboxMessage.findFirst({
      where: { channel: "EMAIL", mailboxId: null, status: "HELD", errorCode: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { error: true },
    }),
  ]);
  return {
    active: active && viewOf(active),
    draft: draft && viewOf(draft),
    serverSender: settings().MAIL_FROM,
    testTo: by.user.email,
    quiet: workspace,
    held: held?.error ?? null,
  };
}

/** Checks the service, keeps it as a draft and sends the test email. The service in use stays as it is. */
export async function tryMailService(by: By, input: z.infer<typeof mailServiceInput>): Promise<{ domainChecked: boolean }> {
  requireSettings(by, "workspace");
  const { secret: typed, host, port, security, userName, ...choice } = input;
  const smtp = choice.kind === "smtp";
  const saved = await Promise.all([rowOf(by.workspaceId, false), rowOf(by.workspaceId, true)]);
  // A saved password is only ever used at the server it was entered for.
  const same = saved.find(
    (row) => row?.kind === choice.kind && (!smtp || (row.host === host && (row.userName ?? "") === userName)),
  );
  const secret = typed || readSecret(same?.secret, MAIL_SECRET) || "";
  if (!secret && (!smtp || userName))
    throw invalid("Something is missing.", { secret: smtp ? "Enter the password." : "Enter the key." });

  const data = {
    ...choice,
    secret: secret ? encrypt(secret, MAIL_SECRET) : null,
    secretHint: secret && !smtp ? secretHint(secret) : null,
    ...(smtp ? { host, port, security, userName: userName || null } : { host: null, port: null, security: null, userName: null }),
  };
  const service = readyService(data);
  let domainChecked = true;
  try {
    if (service.kind === "smtp") await checkSmtp(service.server);
    else if (service.kind === "resend") domainChecked = await checkResend({ key: service.key }, service.from);
    else await checkToSend({ key: service.key }, service.from);
    const content = {
      title: "Your email service works",
      paragraphs: ["This is the test email of InvizoCRM. Go back to the email settings and say that it arrived."],
      footer: "Sent because you are setting up the email service of your workspace.",
    };
    const mail = { to: by.user.email, subject: "Test email from InvizoCRM", ...mailBody(content) };
    await sendThrough(service, mail, randomBytes(16).toString("hex"));
  } catch (error) {
    if (!(error instanceof MailError)) throw error;
    const field = error.kind === "sender" ? "fromEmail" : error.kind === "key" ? (smtp && !userName ? "host" : "secret") : null;
    throw invalid(error.message, field ? { [field]: error.message } : undefined);
  }
  const fresh = { ...data, createdById: by.user.id, createdAt: new Date() };
  await workspaceDb(by.workspaceId).mailService.upsert({
    where: { workspaceId_active: { workspaceId: by.workspaceId, active: false } },
    create: { ...fresh, workspaceId: by.workspaceId, active: false, hookToken: randomBytes(24).toString("base64url") },
    update: fresh,
  });
  return { domainChecked };
}

/** Email that waited because the old service refused goes out through the new one. */
async function releaseHeld(workspaceId: string): Promise<void> {
  await workspaceDb(workspaceId).outboxMessage.updateMany({
    where: { channel: "EMAIL", mailboxId: null, status: "HELD" },
    data: { status: "QUEUED", sendAfter: new Date(), errorCode: null, error: null, attempts: 0 },
  });
  await forgetHealth(workspaceId, "email");
  wakeOutbox(workspaceId);
}

/** The admin got the test email. */
export async function activateMailService(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const draft = await db.mailService.findFirst({ where: { workspaceId: by.workspaceId, active: false } });
    if (!draft) throw conflict("no_draft", "There is no tested service to switch to. Send the test email again.");
    const old = await db.mailService.findFirst({ where: { workspaceId: by.workspaceId, active: true } });
    if (old) await db.mailService.delete({ where: { id: old.id } });
    // The address for notices is already entered at the service, so it stays when only the key or sender changed.
    const kept =
      old?.kind === draft.kind ? { hookToken: old.hookToken, hookSecret: old.hookSecret, lastNoticeAt: old.lastNoticeAt } : {};
    await db.mailService.update({ where: { id: draft.id }, data: { ...kept, active: true, activeAt: new Date() } });
    await recordChange(db, by.workspaceId, by.actor, "settings", subject(by), {
      emailService: { from: facts(old), to: facts(draft) },
    });
  });
  await releaseHeld(by.workspaceId);
}

export async function dropMailDraft(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceDb(by.workspaceId).mailService.deleteMany({ where: { workspaceId: by.workspaceId, active: false } });
}

/** Back to the server setting. The saved key is deleted. */
export async function removeMailService(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const old = await db.mailService.findFirst({ where: { workspaceId: by.workspaceId, active: true } });
    if (!old) return;
    await db.mailService.delete({ where: { id: old.id } });
    await recordChange(db, by.workspaceId, by.actor, "settings", subject(by), {
      emailService: { from: facts(old), to: facts(null) },
    });
  });
  await releaseHeld(by.workspaceId);
}

export async function saveHookSecret(by: By, hookSecret: string): Promise<void> {
  requireSettings(by, "workspace");
  const { count } = await workspaceDb(by.workspaceId).mailService.updateMany({
    where: { workspaceId: by.workspaceId, active: true, kind: { not: "smtp" } },
    data: { hookSecret: encrypt(hookSecret, MAIL_SECRET) },
  });
  if (!count) throw conflict("no_service", "Choose an email service first.");
}
