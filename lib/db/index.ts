import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, PrismaClient } from "@prisma/client";
import { settings } from "@/lib/settings/env";

/**
 * Two ways into the database:
 *
 * - `workspaceDb(id)` and `workspaceTx(id, ...)` connect as invizo_app. Row-level security shows and accepts only
 *   rows of that workspace, even when a query forgets its own filter. All product code uses these.
 * - `systemDb()` connects as invizo_system and sees every workspace. Only sign-in, the worker's sweeps and
 *   lookups that start from a public key may use it, and they switch to `workspaceDb` once the workspace is known.
 */

const clients = globalThis as unknown as { invizoApp?: PrismaClient; invizoSystem?: PrismaClient };
const log: Prisma.LogLevel[] = process.env.NODE_ENV === "test" ? [] : ["error"];

/**
 * Prisma opens two connections per processor and one more. On a server with one processor that is three, and a few people
 * at once then wait until they get an error. App and worker have two of these clients each: 60 of the 100 in Postgres.
 */
function withConnections(address: string): string {
  const url = new URL(address);
  if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", "15");
  return url.href;
}

/**
 * Code inside a transaction may still ask for something through `workspaceDb`, which takes a second connection. If
 * every connection were held by a transaction waiting for a second one, none could go on. So a third of them is kept
 * free: only so many transactions run at once, and the next ones wait their turn.
 */
type Line = { inside: AsyncLocalStorage<true>; waiting: (() => void)[]; running: number };
const shared = globalThis as unknown as { invizoLine?: Line };
const line: Line = (shared.invizoLine ??= { inside: new AsyncLocalStorage<true>(), waiting: [], running: 0 });

function transactionsAtOnce(): number {
  const limit = Number(new URL(withConnections(settings().DATABASE_URL)).searchParams.get("connection_limit"));
  return Math.max(1, Math.floor((limit * 2) / 3) || 1);
}

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  // A transaction started from within another one must not wait for the outer one to end.
  if (line.inside.getStore()) return work();
  if (line.running >= transactionsAtOnce()) await new Promise<void>((go) => line.waiting.push(go));
  else line.running += 1;
  try {
    return await line.inside.run(true, work);
  } finally {
    // The place goes straight to the next in line, so `running` stays as it is.
    const next = line.waiting.shift();
    if (next) next();
    else line.running -= 1;
  }
}

function appClient(): PrismaClient {
  clients.invizoApp ??= new PrismaClient({ datasourceUrl: withConnections(settings().DATABASE_URL), log });
  return clients.invizoApp;
}

export function systemDb(): PrismaClient {
  clients.invizoSystem ??= new PrismaClient({ datasourceUrl: withConnections(settings().DATABASE_SYSTEM_URL), log });
  return clients.invizoSystem;
}

export type Tx = Prisma.TransactionClient;
export type WorkspaceDb = Tx;

function requireWorkspace(workspaceId: string): void {
  if (typeof workspaceId !== "string" || workspaceId === "") {
    throw new Error("A workspace is required for this database call.");
  }
}

/** Runs `work` in one transaction that can only see and change the given workspace. */
export async function workspaceTx<T>(
  workspaceId: string,
  work: (tx: Tx) => Promise<T>,
  options?: { timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel },
): Promise<T> {
  requireWorkspace(workspaceId);
  return inTurn(() =>
    appClient().$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.workspace_id', ${workspaceId}, true)`;
        return work(tx);
      },
      { timeout: options?.timeout ?? 15_000, maxWait: 10_000, isolationLevel: options?.isolationLevel },
    ),
  );
}

/** A client for single queries in one workspace. For several queries that belong together use `workspaceTx`. */
export function workspaceDb(workspaceId: string): WorkspaceDb {
  requireWorkspace(workspaceId);
  const client = appClient();
  const scoped = client.$extends({
    query: {
      async $allOperations({ args, query }) {
        const [, result] = await client.$transaction([
          client.$executeRaw`SELECT set_config('app.workspace_id', ${workspaceId}, true)`,
          query(args) as Prisma.PrismaPromise<unknown>,
        ]);
        return result;
      },
    },
  });
  // The extended client would open a transaction without the workspace set, so that door is closed.
  return new Proxy(scoped as unknown as Tx, {
    get(target, property, receiver) {
      if (property === "$transaction") throw new Error("Use workspaceTx for a transaction in a workspace.");
      return Reflect.get(target, property, receiver);
    },
  });
}

/** Closes all connections. For scripts, the worker's shutdown and tests. */
export async function closeDb(): Promise<void> {
  await Promise.all([clients.invizoApp?.$disconnect(), clients.invizoSystem?.$disconnect()]);
  clients.invizoApp = undefined;
  clients.invizoSystem = undefined;
}
