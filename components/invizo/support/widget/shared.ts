import type { Act, OfferedTimes } from "@/lib/assistant/acts";
import type { PropertyCard } from "@/lib/properties/cards";
import type { WidgetStrings } from "@/lib/support/widget-strings";

export type Msg = {
  id: string;
  from: "visitor" | "agent" | "system" | "bot";
  body: string;
  at: string;
  images?: { name: string; url: string }[];
  homes?: PropertyCard[];
  sources?: { heading: string; link: string | null }[];
  turnId?: string;
  /** The bot is waiting for a yes or no on this message. */ confirm?: string;
  /** What the message is about when the server wrote it, so it is worded here in the visitor's language. */ act?: Act;
  /** Free times to choose from. */ times?: OfferedTimes;
  article?: { title: string; slug: string };
  translated?: { original: string; language: string };
  /** Arrived while the visitor was watching, so it is animated in. */ live?: boolean;
};
export type Article = { id: string; title: string; slug: string; snippet: string };
export type Rating = "happy" | "neutral" | "unhappy";
export type View = "home" | "messages";
export type PrechatField = { key: string; label: string; required: boolean };
export type { WidgetStrings };

// Mirrors the server's checks in lib/support/attachments.ts, which remain the ones that count.
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_MESSAGE = 2000;

export function sentAt(at: string, lang: string, justNow: string) {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return "";
  return Date.now() - when.getTime() < 60_000 ? justNow : when.toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" });
}
