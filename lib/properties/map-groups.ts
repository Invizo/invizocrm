export type Spot = { id: string; x: number; y: number };

/** Puts places that would cover each other on the screen into one group. The order of the list decides who leads. */
export function groupSpots(spots: readonly Spot[], apart: number): string[][] {
  const cells = new Map<string, { x: number; y: number; ids: string[] }[]>();
  const groups: string[][] = [];
  for (const { id, x, y } of spots) {
    const column = Math.floor(x / apart);
    const row = Math.floor(y / apart);
    const near = [-1, 0, 1]
      .flatMap((right) => [-1, 0, 1].flatMap((down) => cells.get(`${column + right}:${row + down}`) ?? []))
      .find((group) => Math.abs(group.x - x) < apart && Math.abs(group.y - y) < apart);
    if (near) {
      near.ids.push(id);
      continue;
    }
    const ids = [id];
    const key = `${column}:${row}`;
    cells.set(key, [...(cells.get(key) ?? []), { x, y, ids }]);
    groups.push(ids);
  }
  return groups;
}
