/** What an agent folded away in the inbox details panel, by card key; "panel" is the whole column. Only folded keys are kept. */
export type Collapsed = Record<string, boolean>;

/** Reads the saved choice. Anything that is not an object of `true` values counts as nothing folded. */
export function parseCards(raw: string): Collapsed {
  try {
    const saved = JSON.parse(raw) as unknown;
    return saved && typeof saved === "object" && !Array.isArray(saved)
      ? Object.fromEntries(Object.entries(saved as Collapsed).filter(([, v]) => v === true))
      : {};
  } catch {
    return {};
  }
}

/** The choice after folding (`true`) or unfolding (`false`) some keys. */
export function applyCards(current: Collapsed, change: Collapsed): Collapsed {
  return Object.fromEntries(Object.entries({ ...current, ...change }).filter(([, v]) => v === true));
}

/** The `]` key folds the panel from anywhere but a field the agent is typing in. */
export function isPanelShortcut(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: unknown }) {
  if (event.key !== "]" || event.metaKey || event.ctrlKey || event.altKey) return false;
  const el = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  return !(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? "")));
}
