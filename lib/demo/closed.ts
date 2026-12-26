import net from "node:net";
import { settings } from "@/lib/settings/env";

/** Said to the visitor and to the code that wanted to reach another service. */
export class DemoClosedError extends Error {
  constructor(message = "The demo does not connect to other services.") {
    super(message);
    this.name = "DemoClosedError";
  }
}

/** Called wherever the server would look up or call an address outside, so that no name lookup leaves it either. */
export function assertNotDemo(): void {
  if (settings().DEMO_MODE) throw new DemoClosedError();
}

const PORTS: Record<string, number> = {
  "http:": 80,
  "https:": 443,
  "postgresql:": 5432,
  "postgres:": 5432,
  "redis:": 6379,
  "rediss:": 6379,
};
const nameOf = (host: string) => host.replace(/^\[|\]$/g, "").toLowerCase();

/** The database, the queue and the file storage: the only places a demo server talks to. */
export function ownServices(): Set<string> {
  const { DATABASE_URL, DATABASE_SYSTEM_URL, REDIS_URL, STORAGE_ENDPOINT } = settings();
  return new Set(
    [DATABASE_URL, DATABASE_SYSTEM_URL, REDIS_URL, STORAGE_ENDPOINT].map((address) => {
      const url = new URL(address);
      return `${nameOf(url.hostname)}:${url.port || PORTS[url.protocol]}`;
    }),
  );
}

type Target = { host?: string | null; port?: number | string | null; path?: string | null };

/** `socket.connect` takes (options), (port, host), (path), or the list Node has made of them already. */
function targetOf(args: unknown[]): Target {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first !== null) return first as Target;
  if (typeof first === "string" && Number.isNaN(Number(first))) return { path: first };
  return { port: first as number, host: typeof args[1] === "string" ? args[1] : undefined };
}

/**
 * The last barrier: every TCP connection of this process goes through here, whatever library opens it. The checks in
 * lib/security come first and answer in words; this one holds when somebody forgets them. Returns how to undo it, for
 * the tests.
 */
export function closeNetwork(allowed = ownServices()): () => void {
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const { host, port, path } = targetOf(args);
    if (!path && !allowed.has(`${nameOf(host || "localhost")}:${Number(port)}`)) {
      process.nextTick(() => this.destroy(new DemoClosedError()));
      return this;
    }
    return (original as (...given: unknown[]) => net.Socket).apply(this, args);
  } as typeof original;
  return () => {
    net.Socket.prototype.connect = original;
  };
}
