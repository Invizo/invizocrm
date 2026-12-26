import { Redis } from "ioredis";
import { settings } from "@/lib/settings/env";

export function getRedisUrl(): string {
  return settings().REDIS_URL;
}

export function createRedisConnection() {
  return new Redis(getRedisUrl(), {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}

/** For BullMQ. Given options instead of a connection, a queue or worker opens its own and closes it with `close()`. */
export function queueConnection() {
  return { url: getRedisUrl(), maxRetriesPerRequest: null, enableReadyCheck: false };
}
