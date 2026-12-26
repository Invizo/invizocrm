/**
 * How many parts a text message is sent and charged as.
 * The GSM alphabet fits 160 characters in one text, or 153 in each part of a longer one. One character outside it,
 * such as ş, 你 or a curly quote, switches the whole text to 70, or 67 in each part.
 */
const GSM = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
/** These take two places. */
const GSM_DOUBLE = new Set("\f^{}\\[~]|€");

export type TextLength = { parts: number; used: number; perPart: number; left: number; unusual: string[] };

export function textLength(text: string): TextLength {
  const characters = [...text];
  const unusual = [...new Set(characters.filter((c) => !GSM.has(c) && !GSM_DOUBLE.has(c)))];
  const plain = unusual.length === 0;
  const size = (c: string) => (plain ? (GSM_DOUBLE.has(c) ? 2 : 1) : c.length);
  const [single, joined] = plain ? [160, 153] : [70, 67];
  const total = characters.reduce((sum, c) => sum + size(c), 0);
  if (total <= single) return { parts: total ? 1 : 0, used: total, perPart: single, left: single - total, unusual };
  // A character of two places is never cut in half, so a part can end one place early.
  let parts = 1;
  let used = 0;
  for (const c of characters) {
    if (used + size(c) > joined) {
      parts++;
      used = 0;
    }
    used += size(c);
  }
  return { parts, used: total, perPart: joined, left: joined - used, unusual };
}
