import { connect, type Socket } from "node:net";
import { Readable } from "node:stream";
import { createTransport } from "nodemailer";
import { assertNotDemo } from "@/lib/demo/closed";
import { fromLine, MailError, type Mail, type MailFrom, type SentMail } from "@/lib/mail/types";
import { OutsideAddressError, resolveOutside } from "@/lib/security/outside";

const LIMITS = { connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 15_000 };

export type SmtpServer = {
  host: string;
  port: number;
  /** tls: encrypted from the first byte. starttls: encrypted after a greeting, and refused without it. */
  security: "tls" | "starttls";
  user: string | null;
  password: string | null;
  /** Typed in by somebody who is not an admin: servers inside the own network are refused. */
  publicOnly?: boolean;
};
/** A server from the settings file, or one an admin typed in. */
export type SmtpTarget = { url: string } | SmtpServer;

/** The finished message as it goes over the wire. Also what is put into the sent folder of a mailbox. */
export async function composeMail(mail: Mail & { messageId?: string; cc?: string[]; bcc?: string[] }, from: MailFrom | string) {
  const built = await createTransport({ streamTransport: true, buffer: true, newline: "windows" }).sendMail({
    from: typeof from === "string" ? from : fromLine(from),
    ...mail,
    attachments: mail.attachments?.map((file) => ({
      ...file,
      content: typeof file.content === "string" ? file.content : Buffer.from(file.content),
    })),
  });
  return { raw: built.message as Buffer, envelope: built.envelope, messageId: built.messageId };
}

async function openSocket(server: SmtpServer): Promise<Socket> {
  const host = await resolveOutside(server.host, server.publicOnly);
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: server.port, timeout: LIMITS.connectionTimeout });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once("timeout", () => fail(new Error("No answer in time.")));
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.removeAllListeners("timeout");
      socket.removeListener("error", fail);
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}

async function transportFor(target: SmtpTarget) {
  assertNotDemo();
  if ("url" in target) return createTransport({ url: target.url, ...LIMITS } as Parameters<typeof createTransport>[0]);
  let connection: Socket;
  try {
    connection = await openSocket(target);
  } catch (error) {
    if (error instanceof OutsideAddressError) throw new MailError("key", error.message);
    throw new MailError("busy", `The mail server ${target.host} could not be reached.`);
  }
  return createTransport({
    host: target.host,
    port: target.port,
    secure: target.security === "tls",
    requireTLS: target.security === "starttls",
    connection,
    tls: { servername: target.host },
    ...(target.user && { auth: { user: target.user, pass: target.password ?? "" } }),
    ...LIMITS,
  } as Parameters<typeof createTransport>[0]);
}

type SmtpFailure = Error & { code?: string; responseCode?: number; command?: string; response?: string };

function problemOf(error: SmtpFailure, handedOver: boolean, host: string): MailError {
  const code = error.responseCode ?? 0;
  const said = error.response ? ` It said: ${error.response.slice(0, 200)}` : "";
  if (error.code === "EAUTH") return new MailError("key", `The mail server refused the user name or password.${said}`);
  if (error.code === "ETLS") return new MailError("key", "The mail server offers no encrypted connection this way.");
  if (code >= 500) {
    if (error.command === "MAIL FROM") return new MailError("sender", `The mail server refuses this sender.${said}`);
    if (error.command === "RCPT TO") return new MailError("address", `The mail server refuses this address.${said}`);
    return new MailError("message", `The mail server refused the email.${said}`);
  }
  if (code >= 400) return new MailError("busy", `The mail server asks to try again later.${said}`);
  // SMTP has no way to ask whether an email got through, so it is not sent a second time by itself.
  if (handedOver) return new MailError("unknown", "The connection broke after the email was handed over.");
  return new MailError("busy", `The mail server${host ? ` ${host}` : ""} could not be reached.`);
}

export async function sendRaw(
  target: SmtpTarget,
  message: { raw: Buffer; envelope: { from: string | false; to: string[] }; messageId?: string },
): Promise<SentMail> {
  const transport = await transportFor(target);
  let handedOver = false;
  const raw = Readable.from([message.raw]);
  raw.once("end", () => {
    handedOver = true;
  });
  try {
    await transport.sendMail({ envelope: { from: message.envelope.from || "", to: message.envelope.to }, raw });
    return { providerId: message.messageId ?? null };
  } catch (error) {
    throw problemOf(error as SmtpFailure, handedOver, "url" in target ? "" : target.host);
  } finally {
    transport.close();
  }
}

export async function sendBySmtp(target: SmtpTarget, from: MailFrom | string, mail: Mail): Promise<SentMail> {
  return sendRaw(target, await composeMail(mail, from));
}

/** Signs in without sending anything. */
export async function checkSmtp(target: SmtpTarget): Promise<void> {
  const transport = await transportFor(target);
  try {
    await transport.verify();
  } catch (error) {
    throw problemOf(error as SmtpFailure, false, "url" in target ? "" : target.host);
  } finally {
    transport.close();
  }
}
