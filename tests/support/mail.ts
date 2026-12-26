import { systemDb } from "@/lib/db";
import { runOutbox } from "@/lib/outbox/run";

/** Reads emails from the mail catcher that `pnpm services` starts. */
const base = `http://127.0.0.1:${process.env.MAIL_WEB_PORT ?? "47825"}/api/v1`;

export type CaughtMail = {
  subject: string;
  html: string;
  text: string;
  attachments: { filename: string; partId: string; id: string }[];
};

/** Sends what waits for this address now, instead of when the worker looks next. */
async function sendWaiting(address: string): Promise<void> {
  const waiting = await systemDb().outboxMessage.findMany({
    where: { toAddress: address.toLowerCase(), status: "QUEUED", sendAfter: { lte: new Date() } },
    distinct: ["workspaceId"],
    select: { workspaceId: true },
  });
  for (const { workspaceId } of waiting) await runOutbox(workspaceId);
}

export async function mailsTo(address: string): Promise<CaughtMail[]> {
  await sendWaiting(address);
  const list = (await (await fetch(`${base}/search?query=${encodeURIComponent(`to:"${address}"`)}`)).json()) as {
    messages: { ID: string }[];
  };
  return Promise.all(
    list.messages.map(async ({ ID }) => {
      const message = (await (await fetch(`${base}/message/${ID}`)).json()) as {
        Subject: string;
        HTML: string;
        Text: string;
        Attachments: { FileName: string; PartID: string }[];
      };
      return {
        subject: message.Subject,
        html: message.HTML,
        text: message.Text,
        attachments: message.Attachments.map((file) => ({ filename: file.FileName, partId: file.PartID, id: ID })),
      };
    }),
  );
}

/** Newest email to the address. Waits a moment, because delivery is not part of the request that sent it. */
export async function lastMailTo(address: string, count = 1): Promise<CaughtMail> {
  for (let tries = 0; tries < 40; tries += 1) {
    const mails = await mailsTo(address);
    if (mails.length >= count) return mails[0];
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`No email number ${count} for ${address}`);
}

export const attachmentText = async (file: { id: string; partId: string }) =>
  (await fetch(`${base}/message/${file.id}/part/${file.partId}`)).text();

export const linkIn = (mail: CaughtMail): string => {
  const found = /https?:\/\/\S+/.exec(mail.text.replace(/\n\n/g, " \n"));
  if (!found) throw new Error("No link in the email");
  return found[0];
};
