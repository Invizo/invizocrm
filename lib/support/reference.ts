// How a conversation is quoted to people. Numbers restart per website, so the website's code goes in front.
// Reachable from the browser: no server imports here.

export const WEBSITE_CODE = /^[A-Z]{2,5}$/;
export const WEBSITE_CODE_HELP = "A reference code is two to five letters, such as DTA.";

/** A website without a code yet (it gets one the first time it is needed) is quoted by number alone. */
export const formatReference = (code: string | null | undefined, number: number) => (code ? `${code}-${number}` : `#${number}`);

/** `DTA-3` as typed by anyone, with or without a leading #. */
export function parseReference(search: string) {
  const match = /^#?\s*([a-z]{2,5})-(\d{1,9})$/i.exec(search.trim());
  return match ? { code: match[1].toUpperCase(), number: Number(match[2]) } : null;
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A short code from the name: initials of up to three words, else the first letters. Never one that is taken. */
export function suggestCode(name: string, taken: ReadonlySet<string>) {
  const words = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean);
  const joined = words.join("");
  const initials = words
    .slice(0, 3)
    .map((word) => word[0])
    .join("");
  const base = [
    initials.length > 1 ? initials : joined.slice(0, 3),
    joined.slice(0, 3),
    joined.slice(0, 4),
    joined.slice(0, 5),
  ].map((code) => (code.length > 1 ? code : "PR"));
  for (const code of base) if (!taken.has(code)) return code;
  const stem = base[0].slice(0, 3);
  for (const a of LETTERS) if (!taken.has(`${stem}${a}`)) return `${stem}${a}`;
  for (const a of LETTERS) for (const b of LETTERS) if (!taken.has(`${stem}${a}${b}`)) return `${stem}${a}${b}`;
  throw new Error("No free reference code");
}
