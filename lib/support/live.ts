/**
 * Live updates. A change publishes a short signal on a Redis
 * channel; every open stream of this process hears it and tells its client to fetch now. The signal carries no
 * data, so permission checks stay in the routes the clients already call, and a stray signal costs one fetch.
 * Without Redis nothing is published or streamed and the clients keep polling.
 */
import { Redis } from "ioredis";
import { getRedisUrl } from "@/lib/queue/redis";
import { isTestRun } from "@/lib/settings/env";

export const workspaceChannel = (workspaceId: string) => `support:workspace:${workspaceId}`;
export const ticketChannel = (ticketId: string) => `support:ticket:${ticketId}`;

export const HEARTBEAT_MS = 20_000;
export const STREAM_MAX_MS = 5 * 60_000;
export const MAX_STREAMS = 2000;
/** Bursts of changes become one signal. */
const COALESCE_MS = 100;

/** What the module needs from Redis, so a test can run without it. */
export type Transport = {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  onMessage(handler: (channel: string, message: string) => void): void;
};

let transport: Transport | null | undefined;

function redisTransport(url: string): Transport {
  // The offline queue lets the first signal after start-up wait for the connection instead of being dropped.
  const options = {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: true,
    retryStrategy: (times: number) => Math.min(times * 500, 5000),
  };
  const pub = new Redis(url, options);
  const sub = new Redis(url, options);
  // A broken connection must not crash the process; signals are best effort.
  pub.on("error", () => undefined);
  sub.on("error", () => undefined);
  return {
    publish: (channel, message) => pub.publish(channel, message),
    subscribe: (channel) => sub.subscribe(channel),
    unsubscribe: (channel) => sub.unsubscribe(channel),
    onMessage: (handler) => sub.on("message", handler),
  };
}

function getTransport(): Transport | null {
  if (transport !== undefined) return transport;
  // The database tests create and change conversations by the hundred; they must not need Redis or keep it connected.
  const url = isTestRun ? undefined : getRedisUrl();
  transport = url ? redisTransport(url) : null;
  transport?.onMessage((channel, message) => fanOut(channel, message));
  return transport;
}

/** Tests replace the transport; null turns live updates off. */
export function setTransportForTests(next: Transport | null) {
  transport = next;
  next?.onMessage((channel, message) => fanOut(channel, message));
}

/** True when a stream can be offered. */
export const liveAvailable = () => getTransport() !== null;

const listeners = new Map<string, Set<(message: string) => void>>();

function fanOut(channel: string, message: string) {
  for (const listener of listeners.get(channel) ?? []) listener(message);
}

/** Tells everyone watching these channels that something changed. Never throws and never waits on a slow Redis. */
export function publishChange(...channels: string[]) {
  const t = getTransport();
  if (!t) return;
  for (const channel of new Set(channels)) void Promise.resolve(t.publish(channel, "changed")).catch(() => undefined);
}

/** Convenience for a ticket: its own channel and its workspace's. */
export const publishTicketChange = (workspaceId: string, ticketId: string) =>
  publishChange(workspaceChannel(workspaceId), ticketChannel(ticketId));

function listen(channel: string, listener: (message: string) => void) {
  const t = getTransport();
  let set = listeners.get(channel);
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
    void Promise.resolve(t?.subscribe(channel)).catch(() => undefined);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) {
      listeners.delete(channel);
      void Promise.resolve(t?.unsubscribe(channel)).catch(() => undefined);
    }
  };
}

let open = 0;
export const openStreams = () => open;

export type StreamOptions = {
  channels: string[];
  signal: AbortSignal;
  /** Called every 15 seconds while the stream is open, for example to keep a visitor marked as present. */
  tick?: () => void | Promise<void>;
  heartbeatMs?: number;
  maxMs?: number;
};

const TICK_MS = 15_000;

/**
 * A server-sent event stream for the given channels. Answers 503 when live updates are off or this process holds
 * too many streams, which tells the client to poll. A client that disconnects, or the maximum age, ends it.
 */
export function openStream(options: StreamOptions): Response {
  if (!liveAvailable() || open >= MAX_STREAMS)
    return new Response(JSON.stringify({ error: "Live updates are not available", code: "unavailable" }), {
      status: 503,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  open += 1;
  const encoder = new TextEncoder();
  let closed = false;
  let cleanup: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          end();
        }
      };
      let pending: ReturnType<typeof setTimeout> | null = null;
      const signal = () => {
        if (pending) return;
        pending = setTimeout(() => {
          pending = null;
          write('data: {"t":"changed"}\n\n');
        }, COALESCE_MS);
      };
      const stops = options.channels.map((channel) => listen(channel, signal));
      const heartbeat = setInterval(() => write('data: {"t":"hb"}\n\n'), options.heartbeatMs ?? HEARTBEAT_MS);
      const ticker = options.tick
        ? setInterval(() => void Promise.resolve(options.tick?.()).catch(() => undefined), TICK_MS)
        : null;
      const expire = setTimeout(end, options.maxMs ?? STREAM_MAX_MS);
      function end() {
        if (closed) return;
        closed = true;
        open -= 1;
        for (const stop of stops) stop();
        clearInterval(heartbeat);
        if (ticker) clearInterval(ticker);
        clearTimeout(expire);
        if (pending) clearTimeout(pending);
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      }
      cleanup = end;
      options.signal.addEventListener("abort", end, { once: true });
      // The first event tells the client the stream is healthy before anything has changed.
      write('retry: 3000\ndata: {"t":"hello"}\n\n');
      if (options.tick) void Promise.resolve(options.tick()).catch(() => undefined);
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
