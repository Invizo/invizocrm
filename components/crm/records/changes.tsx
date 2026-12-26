"use client";

import { useDay } from "@/components/crm/deals/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { AMOUNTS, fieldWords, valueWords, whenKind } from "@/lib/history/words";

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** What an entry of the history changed: "Price: 485,000 to 455,000". */
export function Changes({
  changes,
  names,
}: {
  changes: Record<string, { from?: unknown; to?: unknown }>;
  names: ReadonlyMap<string, string>;
}) {
  const format = useFormat();
  const dayOf = useDay();
  return (
    <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
      {Object.entries(changes).map(([field, { from, to }]) => {
        const words = (value: unknown) => {
          const when = whenKind(field, value);
          if (when) return when === "day" ? dayOf(String(value)) : format.dateTime(String(value));
          return AMOUNTS.has(field) && value ? format.number(Number(value)) : valueWords(value, names);
        };
        return (
          <li key={field} style={{ overflowWrap: "anywhere" }}>
            <span className="muted">{fieldWords(field)}:</span> {isEmpty(from) ? words(to) : `${words(from)} to ${words(to)}`}
          </li>
        );
      })}
    </ul>
  );
}
