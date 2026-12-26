"use client";

import { createContext, useCallback, useContext, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { applyCards, parseCards, type Collapsed } from "@/lib/support/inbox-panel";

const CARDS_KEY = "support-inbox-cards";
const ICON = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;
export const Panel = createContext<{ collapsed: Collapsed; toggle: (key: string) => void }>({
  collapsed: {},
  toggle: () => undefined,
});

const cardListeners = new Set<() => void>();
function subscribeCards(notify: () => void) {
  cardListeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    cardListeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}
function readCards() {
  try {
    return window.localStorage.getItem(CARDS_KEY) ?? "{}";
  } catch {
    // Storage blocked: every card starts open.
    return "{}";
  }
}
/** Which cards the agent folded away. Kept in the browser, so it holds across conversations, reloads and tabs. */
export function useCollapsedCards() {
  // The server renders every card open; the saved choice is applied once the browser takes over.
  const raw = useSyncExternalStore(subscribeCards, readCards, () => "{}");
  const [fallback, setFallback] = useState<Collapsed | null>(null);
  const collapsed = useMemo(() => fallback ?? parseCards(raw), [fallback, raw]);
  // The inbox and its panel each use this hook, and one click can write from both: every write starts from
  // what is saved now, not from what this copy last rendered.
  const current = useCallback(() => fallback ?? parseCards(readCards()), [fallback]);
  /** Folds (`true`) or unfolds (`false`) several keys in one write. */
  const set = useCallback(
    (change: Collapsed) => {
      const next = applyCards(current(), change);
      try {
        window.localStorage.setItem(CARDS_KEY, JSON.stringify(next));
        cardListeners.forEach((notify) => notify());
      } catch {
        // Not saved, but the card still folds for this visit.
        setFallback(next);
      }
    },
    [current],
  );
  const toggle = useCallback((key: string) => set({ [key]: !current()[key] }), [current, set]);
  return { collapsed, toggle, set };
}

/** A card of the details panel that folds to its header. `head` replaces the title where the header says more than a name. */
export function PanelCard({
  cardKey,
  title,
  head,
  actions,
  children,
}: {
  cardKey: string;
  title: string;
  head?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT("support");
  const { collapsed, toggle } = useContext(Panel);
  const headingId = useId();
  const bodyId = useId();
  const closed = Boolean(collapsed[cardKey]);
  const label = t(closed ? "panelExpand" : "panelCollapse", { title });
  return (
    <section
      id={`support-card-${cardKey}`}
      className="support-card support-panel-card"
      aria-labelledby={head ? undefined : headingId}
      aria-label={head ? title : undefined}
      data-collapsed={closed}
    >
      <div className="support-card-head">
        {head ?? <h2 id={headingId}>{title}</h2>}
        <div className="support-panel-actions">
          {closed ? null : actions}
          <button
            type="button"
            className="shell-icon-btn support-panel-btn"
            data-variant="ghost"
            aria-expanded={!closed}
            aria-controls={bodyId}
            aria-label={label}
            title={label}
            onClick={() => toggle(cardKey)}
          >
            <ChevronDown {...ICON} />
          </button>
        </div>
      </div>
      <fieldset id={bodyId} hidden={closed}>
        {children}
      </fieldset>
    </section>
  );
}

export function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{children}</dd>
    </>
  );
}
