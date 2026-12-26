// In-process cap on simultaneous work per key, so one flooding key cannot hold every worker slot.
export type Gate = {
  /** Returns a release function, or null when the key already has its share in flight. */
  enter: (key: string) => (() => void) | null;
};

export function createGate(max: number): Gate {
  const active = new Map<string, number>();
  return {
    enter(key) {
      const n = active.get(key) ?? 0;
      if (n >= max) return null;
      active.set(key, n + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (active.get(key) ?? 1) - 1;
        if (left <= 0) active.delete(key);
        else active.set(key, left);
      };
    },
  };
}
