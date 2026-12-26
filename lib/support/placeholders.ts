// The AI writer marks a fact it does not know as [add: what is missing]. Such a gap must never reach a visitor.
// The editor may store the brackets escaped (\[add: …\]).
// A reply draft marks a fact for the teammate to confirm as [check: what to confirm]; it is held back the same way.
const PLACEHOLDER = /\\?\[\s*(?:add|check)\s*:[^\]]{0,300}\]/i;
/** The opening of such a gap, for queries that leave out text which still has one. */
export const PLACEHOLDER_SQL = "\\[\\s*add\\s*:";
const QUOTED = 80;

/** A long gap is quoted up to its last whole word. */
function quoted(found: string) {
  if (found.length <= QUOTED) return found;
  const cut = found.slice(0, QUOTED);
  const space = cut.lastIndexOf(" ");
  return `${space > 0 ? cut.slice(0, space) : cut}…]`;
}

/** The first unfinished placeholder in any of the texts, as a reader would see it, or null. */
export function findPlaceholder(...texts: (string | null | undefined)[]) {
  for (const text of texts) {
    const found = text?.match(PLACEHOLDER)?.[0];
    if (found) return quoted(found.replace(/\\/g, ""));
  }
  return null;
}

export const placeholderMessage = (found: string) =>
  `This article still has unfinished text: ${found}. Replace it before publishing.`;
