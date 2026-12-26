// Fixed-window limiter held in process memory. Good enough per instance for the public help
// feedback endpoint; the chat API uses a shared store (see support-widget design).

export type Limiter = { take: (key: string, now?: number) => boolean };

export function createLimiter(options: { limit: number; windowMs: number; maxKeys?: number }): Limiter {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const maxKeys = options.maxKeys ?? 10_000;
  return {
    take(key, now = Date.now()) {
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        if (hits.size >= maxKeys) {
          for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
          if (hits.size >= maxKeys) hits.clear();
        }
        hits.set(key, { count: 1, resetAt: now + options.windowMs });
        return true;
      }
      entry.count += 1;
      return entry.count <= options.limit;
    },
  };
}
