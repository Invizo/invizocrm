import type { PropertyCard } from "@/lib/properties/cards";
import { cardPrice } from "@/lib/properties/card-words";

// Browser safe.

/** Our markdown as it reads on a phone: links written out, no marks, the lines kept. */
export const phoneText = (source: string): string =>
  source
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*][ \t]+/gm, "• ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`/g, "")
    .replace(/\[([^\]]+)\]\(((?:[^()]|\([^()]*\))*)\)/g, (_, label: string, url: string) =>
      label === url ? url : `${label}: ${url}`,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** One home in one short line: where it is, what it costs, and its page. */
export const homeLine = (card: PropertyCard, language = "en"): string =>
  [card.name, cardPrice(card, language, "{price} per month"), card.url].filter(Boolean).join(", ");
