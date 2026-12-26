// Browser safe. Sentences with a link or emphasis inside them.
import { Fragment, type ReactNode } from "react";

const TAG = /<(\w+)>(.*?)<\/\1>/g;

/** Tag names used in a message, for the parity test. */
export const tagsOf = (text: string) => [...new Set([...text.matchAll(TAG)].map((match) => match[1]))].sort();

/**
 * Renders `"Read the <link>refund policy</link> for the exact terms."` with the tagged words wrapped
 * by the matching function, so translators can move the link inside the sentence:
 *
 *   rich(t("refundLine"), { link: (words) => <Link href="/refund-policy">{words}</Link> })
 *
 * A tag with no function is shown as plain words.
 */
export function rich(text: string, tags: Record<string, (words: string) => ReactNode>): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TAG)) {
    const [whole, name, words] = match;
    const start = match.index ?? 0;
    if (start > last) parts.push(text.slice(last, start));
    parts.push(<Fragment key={start}>{tags[name] ? tags[name](words) : words}</Fragment>);
    last = start + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
