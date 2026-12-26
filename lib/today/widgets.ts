/** The widgets of Today, in the standard order of their column. Safe in the browser. */
export const WIDGETS = {
  setup: { column: "main", fixed: true },
  waiting: { column: "main", fixed: true },
  day: { column: "main" },
  stuck: { column: "main" },
  week: { column: "main" },
  tasks: { column: "side" },
  bot: { column: "side" },
  offers: { column: "side" },
  match: { column: "side" },
  cash: { column: "side" },
  ahead: { column: "side", extra: true },
  stale: { column: "side", extra: true },
} as const satisfies Record<string, { column: Column; fixed?: true; extra?: true }>;

export type Column = "main" | "side";
export type Widget = keyof typeof WIDGETS;
export type Arrangement = Record<Column, Widget[]>;

export const NAMES = Object.keys(WIDGETS) as Widget[];
export const isWidget = (name: unknown): name is Widget => typeof name === "string" && Object.hasOwn(WIDGETS, name);
export const isFixed = (name: Widget) => "fixed" in WIDGETS[name];

const standardOf = (column: Column) => NAMES.filter((name) => WIDGETS[name].column === column && !("extra" in WIDGETS[name]));
export const STANDARD: Arrangement = { main: standardOf("main"), side: standardOf("side") };

/**
 * What a person saved, made whole: names nobody knows any more and doubles are left out, and what may not be removed is
 * put back at the top.
 */
export function arrange(saved: unknown): Arrangement {
  const lists = saved as Partial<Record<Column, unknown>> | null;
  if (!Array.isArray(lists?.main) || !Array.isArray(lists.side)) return { main: [...STANDARD.main], side: [...STANDARD.side] };
  const seen = new Set<Widget>();
  const known = (list: unknown[]) => list.filter(isWidget).filter((name) => !seen.has(name) && seen.add(name));
  const [main, side] = [known(lists.main), known(lists.side)];
  return { main: [...NAMES.filter((name) => isFixed(name) && !seen.has(name)), ...main], side };
}
