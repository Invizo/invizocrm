import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls, { type TLSSocket } from "node:tls";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";

/**
 * A small mail server in memory with IMAP and SMTP over TLS, as far as InvizoCRM uses them. It sends nothing anywhere:
 * what is handed over stays in `sent`. Its certificate is made for the run and trusted by this process only.
 */

type Kept = { uid: number; raw: Buffer; flags: string[]; at: Date; parsed: ParsedMail };
type Folder = { validity: number; next: number; messages: Kept[]; use: string };

const quoted = (text: string | null | undefined) =>
  text ? `"${text.replace(/[\r\n]/g, " ").replace(/(["\\])/g, "\\$1")}"` : "NIL";
const people = (value: AddressObject | AddressObject[] | undefined) => {
  const list = [value ?? []].flat().flatMap((entry) => entry.value);
  if (!list.length) return "NIL";
  return `(${list
    .map(({ name, address = "" }) => {
      const [user, host] = address.split("@");
      return `(${quoted(name)} NIL ${quoted(user)} ${quoted(host)})`;
    })
    .join("")})`;
};
const envelopeOf = ({ parsed: mail }: Kept) =>
  `(${[
    ...[quoted(mail.date?.toUTCString()), quoted(mail.subject), people(mail.from), people(mail.from), people(mail.replyTo)],
    ...[people(mail.to), people(mail.cc), "NIL", quoted(mail.inReplyTo), quoted(mail.messageId)],
  ].join(" ")})`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = (date: Date) =>
  `${String(date.getUTCDate()).padStart(2, "0")}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()} ${date.toISOString().slice(11, 19)} +0000`;

export async function startMailServer({ user, password }: { user: string; password: string }) {
  const folder = mkdtempSync(join(tmpdir(), "invizocrm-mail-server-"));
  const [keyFile, certFile] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost"],
      ...["-addext", "subjectAltName=DNS:localhost", "-keyout", keyFile, "-out", certFile],
    ],
    { stdio: "ignore" },
  );
  const [key, cert] = [readFileSync(keyFile), readFileSync(certFile, "utf8")];
  rmSync(folder, { recursive: true });
  const connect = tls.connect;
  const trusting = (...given: unknown[]) => {
    const options = given.find((entry) => typeof entry === "object" && entry !== null) as { ca?: string } | undefined;
    if (options) options.ca ??= cert;
    return (connect as (...args: unknown[]) => TLSSocket)(...given);
  };
  tls.connect = trusting as typeof tls.connect;

  const folders = new Map<string, Folder>([
    ["INBOX", { validity: 100, next: 1, messages: [], use: "" }],
    ["Sent", { validity: 200, next: 1, messages: [], use: "\\Sent" }],
    ["Archive", { validity: 300, next: 1, messages: [], use: "" }],
  ]);
  const sent: { from: string; to: string[]; raw: string }[] = [];
  const state = { password, refuse: null as string | null, appended: 0 };
  const sockets = new Set<TLSSocket>();

  async function add(name: string, raw: string | Buffer, flags: string[] = []): Promise<number> {
    const box = folders.get(name)!;
    const bytes = Buffer.from(raw);
    const parsed = await simpleParser(bytes);
    const uid = box.next++;
    box.messages.push({ uid, raw: bytes, flags, at: parsed.date ?? new Date(), parsed });
    return uid;
  }

  const imap = tls.createServer({ key, cert }, (socket) => {
    let selected: Folder | null = null;
    let waiting = Buffer.alloc(0);
    let literal: { before: string; size: number } | null = null;
    const say = (line: string | Buffer) => socket.write(line);

    async function answer(line: string, attached: Buffer | null): Promise<void> {
      const [tag = "", first = "", ...words] = line.split(" ");
      const uid = first.toUpperCase() === "UID";
      const command = (uid ? (words.shift() ?? "") : first).toUpperCase();
      const rest = words.join(" ");
      const done = (text = "OK done") => say(`${tag} ${text}\r\n`);
      if (command === "CAPABILITY") return (say("* CAPABILITY IMAP4rev1 UIDPLUS SPECIAL-USE\r\n"), void done());
      if (command === "LOGIN") {
        const right = rest.replaceAll('"', "") === `${user} ${state.password}`;
        return void done(right ? "OK signed in" : "NO [AUTHENTICATIONFAILED] Wrong user name or password");
      }
      if (command === "LOGOUT") {
        say("* BYE\r\n");
        done();
        return void socket.end();
      }
      if (command === "LIST" || command === "LSUB") {
        if (rest.endsWith('""')) say(`* ${command} (\\Noselect) "/" ""\r\n`);
        else for (const [name, { use }] of folders) say(`* ${command} (${use}) "/" "${name}"\r\n`);
        return void done();
      }
      if (command === "SELECT" || command === "EXAMINE") {
        selected = folders.get(rest.replaceAll('"', "")) ?? null;
        if (!selected) return void done("NO [NONEXISTENT] No such folder");
        say(`* FLAGS (\\Seen \\Draft)\r\n* ${selected.messages.length} EXISTS\r\n* 0 RECENT\r\n`);
        say(`* OK [UIDVALIDITY ${selected.validity}] x\r\n* OK [UIDNEXT ${selected.next}] x\r\n`);
        return void done("OK [READ-WRITE] done");
      }
      if (command === "SEARCH") {
        const header = /HEADER "?message-id"? "?([^"]+)"?/i.exec(rest);
        const from = /UID (\d+):\*/.exec(rest);
        const since = /SINCE "?([\w-]+)"?/i.exec(rest);
        const last = selected!.messages.at(-1)?.uid;
        const found = selected!.messages.filter((message) => {
          if (header) return message.parsed.messageId === header[1];
          if (from) return message.uid >= Number(from[1]) || message.uid === last;
          return !since || +message.at >= +new Date(`${since[1]} UTC`);
        });
        say(`* SEARCH${found.map((message) => ` ${message.uid}`).join("")}\r\n`);
        return void done();
      }
      if (command === "FETCH") {
        const wanted = new Set(
          words[0]!.split(",").flatMap((part) => {
            const [low, high = low] = part.split(":").map(Number);
            return Array.from({ length: high! - low! + 1 }, (_, index) => low! + index);
          }),
        );
        selected!.messages.forEach((message, index) => {
          if (!wanted.has(message.uid)) return;
          const parts: (string | Buffer)[] = [`* ${index + 1} FETCH (UID ${message.uid} FLAGS (${message.flags.join(" ")})`];
          if (/ENVELOPE/i.test(rest)) parts.push(` INTERNALDATE "${dayOf(message.at)}" ENVELOPE ${envelopeOf(message)}`);
          const fields = /BODY\.PEEK\[HEADER\.FIELDS \(([^)]+)\)\]/i.exec(rest);
          if (fields) {
            const names = fields[1]!.toLowerCase().split(" ");
            const head = message.raw
              .toString("latin1")
              .split("\r\n\r\n")[0]!
              .split(/\r\n(?![ \t])/);
            const kept = head.filter((entry) => names.includes(entry.split(":")[0]!.toLowerCase()));
            const block = Buffer.from(`${kept.join("\r\n")}\r\n\r\n`, "latin1");
            parts.push(` BODY[HEADER.FIELDS (${fields[1]})] {${block.length}}\r\n`, block);
          }
          if (/BODY\.PEEK\[\]/i.test(rest)) parts.push(` BODY[]<0> {${message.raw.length}}\r\n`, message.raw);
          say(Buffer.concat([...parts, ")\r\n"].map((part) => Buffer.from(part))));
        });
        return void done();
      }
      if (command === "APPEND") {
        await add(rest.split(" ")[0]!.replaceAll('"', ""), attached!, ["\\Seen"]);
        state.appended++;
        return void done();
      }
      done(["NOOP", "CLOSE", "ID", "UNSELECT", "CHECK"].includes(command) ? "OK done" : "BAD unknown");
    }

    let turn = Promise.resolve();
    socket.on("data", (chunk: Buffer) => {
      waiting = Buffer.concat([waiting, chunk]);
      for (;;) {
        if (literal) {
          if (waiting.length < literal.size + 2) return;
          const { before, size } = literal;
          const attached = waiting.subarray(0, size);
          waiting = waiting.subarray(size + 2);
          literal = null;
          turn = turn.then(() => answer(before, attached));
          continue;
        }
        const end = waiting.indexOf("\r\n");
        if (end < 0) return;
        const line = waiting.subarray(0, end).toString("utf8");
        waiting = waiting.subarray(end + 2);
        const size = /\{(\d+)\+?\}$/.exec(line);
        if (size) {
          literal = { before: line, size: Number(size[1]) };
          if (!line.endsWith("+}")) say("+ go on\r\n");
        } else turn = turn.then(() => answer(line, null));
      }
    });
    say("* OK ready\r\n");
  });

  const smtp = tls.createServer({ key, cert }, (socket) => {
    let text = "";
    let inData = false;
    let letter = { from: "", to: [] as string[] };
    const say = (line: string) => socket.write(`${line}\r\n`);
    socket.on("data", (chunk) => {
      text += chunk.toString("latin1");
      for (;;) {
        const end = text.indexOf(inData ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const line = text.slice(0, end);
        text = text.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          sent.push({ ...letter, raw: Buffer.from(line.replace(/^\.\./gm, "."), "latin1").toString("utf8") });
          say("250 taken");
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO") say("250-localhost\r\n250 AUTH PLAIN");
        else if (command === "AUTH") {
          const [, name, given] = Buffer.from(line.split(" ")[2] ?? "", "base64")
            .toString()
            .split("\0");
          say(name === user && given === state.password ? "235 signed in" : "535 5.7.8 Wrong user name or password");
        } else if (command === "MAIL") {
          letter = { from: /<([^>]*)>/.exec(line)?.[1] ?? "", to: [] };
          say("250 ok");
        } else if (command === "RCPT") {
          if (state.refuse) say(state.refuse);
          else {
            letter.to.push(/<([^>]*)>/.exec(line)?.[1] ?? "");
            say("250 ok");
          }
        } else if (command === "DATA") {
          inData = true;
          say("354 go on");
        } else if (command === "QUIT") {
          say("221 bye");
          socket.end();
        } else say("250 ok");
      }
    });
    say("220 localhost ready");
  });
  for (const server of [imap, smtp]) {
    server.on("tlsClientError", () => undefined);
    server.on("secureConnection", (socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  }
  const at = (server: typeof imap) => ({
    ...{ host: "localhost", port: (server.address() as AddressInfo).port, security: "tls" as const },
  });
  return {
    ...{ state, folders, sent, add, imap: at(imap), smtp: at(smtp) },
    /** A server that was set up again gives every message a new number. */
    renumber(name: string) {
      const box = folders.get(name)!;
      box.validity++;
      box.messages.forEach((message, index) => (message.uid = index + 501));
      box.next = 501 + box.messages.length;
    },
    drop: () => sockets.forEach((socket) => socket.destroy()),
    async close() {
      tls.connect = connect;
      sockets.forEach((socket) => socket.destroy());
      await Promise.all([imap, smtp].map((server) => new Promise((resolve) => server.close(resolve))));
    },
  };
}

/** One raw email. */
export const rawMail = (mail: {
  id: string;
  from: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
  answers?: string;
  at?: Date;
  extra?: string;
}): string =>
  [
    ...[`Message-ID: <${mail.id}>`, `From: ${mail.from}`, `To: ${mail.to}`, `Subject: ${mail.subject}`],
    `Date: ${(mail.at ?? new Date()).toUTCString()}`,
    ...(mail.answers ? [`In-Reply-To: <${mail.answers}>`, `References: <${mail.answers}>`] : []),
    ...(mail.extra ? [mail.extra] : []),
    ...[
      "MIME-Version: 1.0",
      `Content-Type: text/${mail.html ? "html" : "plain"}; charset=utf-8`,
      "",
      mail.html ?? mail.text ?? "",
    ],
    "",
  ].join("\r\n");
