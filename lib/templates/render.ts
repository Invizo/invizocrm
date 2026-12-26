import type { Tx } from "@/lib/db";
import type { Locale } from "@/lib/i18n/locales";
import { homeBlock } from "@/lib/mail/home-block";
import { escapeHtml, mailShell } from "@/lib/mail/layout";
import { cardPrice } from "@/lib/properties/card-words";
import { propertyCards } from "@/lib/properties/cards";
import { MailError } from "@/lib/mail/types";
import type { MailBlock } from "@/lib/templates/blocks";

const linked = (text: string) =>
  escapeHtml(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}" style="color:#4338CA">${url}</a>`);

/** An email a person writes from their own mailbox: no frame around it, and under it what it answers. */
export type Letter = { quote?: { html: string; text: string } };

/** One email from its blocks, as HTML and as plain text. Homes are read now, so price and picture are the current ones. */
export async function renderBlocks(
  db: Tx,
  blocks: readonly MailBlock[],
  footer: string,
  lang: Locale = "en",
  letter?: Letter,
): Promise<{ html: string; text: string }> {
  const cards = await propertyCards(
    db,
    blocks.flatMap((block) => (block.type === "homes" ? block.ids : [])),
  );
  const parts = blocks.map((block): { html: string; text: string } => {
    if (block.type === "heading")
      return {
        html: `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#18181B">${escapeHtml(block.text)}</h1>`,
        text: block.text,
      };
    if (block.type === "text")
      return {
        html: block.text
          .split(/\n{2,}/)
          .map(
            (part) =>
              `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#3F3F46">${linked(part).replace(/\n/g, "<br>")}</p>`,
          )
          .join("\n"),
        text: block.text,
      };
    if (block.type === "button")
      return {
        html: `<p style="margin:8px 0 24px"><a href="${escapeHtml(block.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#4F46E5;color:#FFFFFF;font-size:16px;font-weight:600;text-decoration:none">${escapeHtml(block.label)}</a></p>`,
        text: `${block.label}: ${block.url}`,
      };
    if (block.type === "line")
      return { html: '<hr style="margin:8px 0 24px;border:0;border-top:1px solid #E4E4E7">', text: "---" };
    const homes = block.ids.flatMap((id) => {
      const card = cards.get(id);
      if (!card?.live || !card.name) {
        if (letter) throw new MailError("message", "One of the homes is no longer on offer.");
        return [];
      }
      const place = [card.name, card.place].filter(Boolean).join(", ");
      return [homeBlock({ photo: card.photo, place, price: cardPrice(card, "en", "{price} a month"), url: card.url })];
    });
    return { html: homes.map((home) => home.html).join("\n"), text: homes.map((home) => home.text).join("\n\n") };
  });
  if (letter)
    return {
      html:
        `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"></head>` +
        `<body style="font-family:Arial,Helvetica,sans-serif">${[...parts.map((part) => part.html), letter.quote?.html ?? ""].join("\n")}</body></html>`,
      text: [...parts.map((part) => part.text), letter.quote?.text].filter(Boolean).join("\n\n"),
    };
  return {
    html: mailShell(parts.map((part) => part.html).join("\n"), footer, "", lang),
    text: [...parts.map((part) => part.text), footer].filter(Boolean).join("\n\n"),
  };
}
