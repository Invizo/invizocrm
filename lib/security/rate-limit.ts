import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { ApiError } from "@/lib/http/errors";
import { plainAddress } from "@/lib/security/addresses";
import { createRedisConnection } from "@/lib/queue/redis";

let redis: Redis | undefined;

/** Counts uses of a key in a time window. Keys are hashed, so no address or email is stored in readable form. */
export async function countUse(key: string, windowSeconds: number): Promise<number> {
  redis ??= createRedisConnection();
  const name = `limit:${createHash("sha256").update(key).digest("base64url")}`;
  const [[, count]] = (await redis.multi().incr(name).expire(name, windowSeconds, "NX").exec()) as [
    [Error | null, number],
    unknown,
  ];
  return count;
}

/** How often a key was used in its window so far, without counting this look. */
export async function usesOf(key: string): Promise<number> {
  redis ??= createRedisConnection();
  return Number(await redis.get(`limit:${createHash("sha256").update(key).digest("base64url")}`)) || 0;
}

/** Seconds until the window of a key ends, at least one. */
export async function waitOf(key: string): Promise<number> {
  redis ??= createRedisConnection();
  return Math.max(1, await redis.ttl(`limit:${createHash("sha256").update(key).digest("base64url")}`));
}

export async function limitUse(key: string, max: number, windowSeconds: number): Promise<void> {
  if ((await countUse(key, windowSeconds)) > max) {
    const minutes = Math.ceil(windowSeconds / 60);
    throw new ApiError(429, "too_many", `Too many requests. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`);
  }
}

/**
 * Address of the caller, as the reverse proxy in front of the app reports it: the last entry of X-Forwarded-For.
 * Without a proxy that sets this header a caller could write it themselves, so the app must not be reachable directly.
 */
export const addressOf = (headers: Headers): string | null => plainAddress(headers.get("x-forwarded-for")?.split(",").pop());
export const callerAddress = (request: Request): string => addressOf(request.headers) ?? "direct";

export async function closeRateLimit(): Promise<void> {
  await redis?.quit();
  redis = undefined;
}
