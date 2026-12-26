import type { PropertyCard } from "@/lib/properties/cards";

/**
 * The price of a home in the reader's number format, or nothing when none is given. `month` is the sentence for a rent,
 * with "{price}" in it.
 */
export function cardPrice(card: Pick<PropertyCard, "price" | "currency" | "purpose">, language: string, month: string): string {
  if (!card.price) return "";
  const amount = Number(card.price);
  const maximumFractionDigits = amount % 1 === 0 ? 0 : 2;
  const price = new Intl.NumberFormat(language, { style: "currency", currency: card.currency, maximumFractionDigits }).format(
    amount,
  );
  return card.purpose === "RENT" ? month.replace("{price}", () => price) : price;
}
