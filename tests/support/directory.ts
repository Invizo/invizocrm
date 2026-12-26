import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer, TLSSocket } from "node:tls";

/** A small LDAP directory for tests: bind, search and StartTLS, just enough of RFC 4511. */
export type DirectoryPerson = { dn: string; password: string; attributes: Record<string, string[]> };

export function makeCertificate(host = "localhost"): { key: string; cert: string } {
  const folder = mkdtempSync(join(tmpdir(), "invizo-ldap-"));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  const args = [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-days",
    "2",
    "-subj",
    `/CN=${host}`,
    "-addext",
    `subjectAltName=DNS:${host}`,
    "-keyout",
    key,
    "-out",
    cert,
  ];
  execFileSync("openssl", args, { stdio: "ignore" });
  const made = { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  rmSync(folder, { recursive: true });
  return made;
}

type Node = { tag: number; body: Buffer };
function read(buffer: Buffer): { node: Node; rest: Buffer } | null {
  if (buffer.length < 2) return null;
  let length = buffer[1];
  let start = 2;
  if (length & 0x80) {
    const size = length & 0x7f;
    if (buffer.length < 2 + size) return null;
    length = buffer.readUIntBE(2, size);
    start += size;
  }
  return buffer.length < start + length
    ? null
    : { node: { tag: buffer[0], body: buffer.subarray(start, start + length) }, rest: buffer.subarray(start + length) };
}
function children(buffer: Buffer): Node[] {
  const found: Node[] = [];
  for (let next = read(buffer); next; next = read(next.rest)) found.push(next.node);
  return found;
}
function write(tag: number, ...parts: (Buffer | string)[]): Buffer {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part as string)));
  const length = body.length < 128 ? Buffer.from([body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 255]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}
const result = (tag: number, code: number) => write(tag, write(0x0a, Buffer.from([code])), write(0x04, ""), write(0x04, ""));

function matches(filter: Node, person: DirectoryPerson): boolean {
  if (filter.tag === 0xa0) return children(filter.body).every((part) => matches(part, person));
  if (filter.tag === 0x87)
    return filter.body.toString().toLowerCase() === "objectclass" || filter.body.toString() in person.attributes;
  if (filter.tag !== 0xa3) return false;
  const [name, value] = children(filter.body).map((part) => part.body.toString());
  return (person.attributes[name] ?? []).some((known) => known.toLowerCase() === value.toLowerCase());
}

export class Directory {
  /** Names that tried to bind, so a test can prove that nothing was sent. */
  readonly binds: string[] = [];
  private servers: Server[] = [];
  constructor(
    readonly people: DirectoryPerson[],
    private readonly identity: { key: string; cert: string },
  ) {}

  async listen(kind: "ldaps" | "starttls"): Promise<string> {
    const server =
      kind === "ldaps"
        ? createTlsServer(this.identity, (socket) => this.serve(socket))
        : createServer((socket) => this.serve(socket));
    server.on("tlsClientError", () => undefined);
    this.servers.push(server);
    await new Promise<void>((done) => server.listen(0, "localhost", done));
    return `${kind === "ldaps" ? "ldaps" : "ldap"}://localhost:${(server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    await Promise.all(this.servers.map((server) => new Promise((done) => server.close(done))));
  }

  private serve(socket: Socket): void {
    let waiting: Buffer = Buffer.alloc(0);
    socket.on("error", () => undefined);
    socket.on("data", (part: Buffer) => {
      waiting = Buffer.concat([waiting, part]);
      for (let next = read(waiting); next; next = read(waiting)) {
        waiting = next.rest;
        const [id, request] = children(next.node.body);
        const answer = (...replies: Buffer[]) =>
          replies.forEach((reply) => socket.write(write(0x30, write(0x02, id.body), reply)));
        if (request.tag === 0x60) {
          const [, name, password] = children(request.body);
          const dn = name.body.toString();
          this.binds.push(dn);
          answer(
            result(0x61, this.people.some((person) => person.dn === dn && person.password === password.body.toString()) ? 0 : 49),
          );
        } else if (request.tag === 0x63) {
          const parts = children(request.body);
          const found = this.people.filter((person) => matches(parts[6], person));
          answer(
            ...found.map((person) => {
              const attributes = Object.entries(person.attributes).map(([name, values]) =>
                write(0x30, write(0x04, name), write(0x31, ...values.map((value) => write(0x04, value)))),
              );
              return write(0x64, write(0x04, person.dn), write(0x30, ...attributes));
            }),
            result(0x65, 0),
          );
        } else if (request.tag === 0x77) {
          answer(result(0x78, 0));
          socket.removeAllListeners("data");
          const secure = new TLSSocket(socket, { isServer: true, ...this.identity });
          this.serve(secure);
          return;
        } else if (request.tag === 0x42) socket.end();
      }
    });
  }
}
