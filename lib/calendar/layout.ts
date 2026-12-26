// Browser safe.
export type Placed<T> = { item: T; top: number; height: number; lane: number; lanes: number };

/** Puts events of one day side by side where they overlap. Times are minutes after midnight. */
export function placeEvents<T>(items: readonly { item: T; from: number; to: number }[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
  const out: Placed<T>[] = [];
  let group: Placed<T>[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const placed of group) placed.lanes = ends.length;
    group = [];
    ends = [];
  };
  for (const { item, from, to } of sorted) {
    // A new group starts once everything before it is over.
    if (ends.length && ends.every((end) => end <= from)) close();
    const free = ends.findIndex((end) => end <= from);
    const lane = free === -1 ? ends.length : free;
    ends[lane] = Math.max(to, from + 15);
    const placed = { item, top: from, height: Math.max(to - from, 15), lane, lanes: 1 };
    group.push(placed);
    out.push(placed);
  }
  close();
  return out;
}
