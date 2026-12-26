import { useMemo } from "react";
import { parseMessage, type Inline } from "@/lib/support/message-format";

function Pieces({ inline }: { inline: Inline[] }) {
  return (
    <>
      {inline.map((piece, i) =>
        piece.kind === "bold" ? (
          <strong key={i}>{piece.text}</strong>
        ) : piece.kind === "code" ? (
          <code key={i}>{piece.text}</code>
        ) : piece.kind === "link" ? (
          <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer nofollow">
            {piece.text}
          </a>
        ) : (
          piece.text
        ),
      )}
    </>
  );
}

/** The words of a message as paragraphs, lists, bold, code and links. The inbox and the chat window both use it. */
export function MessageText({ body, end }: { body: string; end?: React.ReactNode }) {
  const blocks = useMemo(() => parseMessage(body), [body]);
  const last = blocks.length - 1;
  return (
    <>
      {blocks.map((block, i) => {
        const after = i === last ? end : null;
        if (block.kind === "p") {
          return (
            <p key={i}>
              <Pieces inline={block.inline} />
              {after}
            </p>
          );
        }
        const items = block.items.map((item, j) => (
          <li key={j}>
            <Pieces inline={item} />
            {j === block.items.length - 1 ? after : null}
          </li>
        ));
        return block.kind === "ul" ? (
          <ul key={i}>{items}</ul>
        ) : (
          <ol key={i} start={block.start}>
            {items}
          </ol>
        );
      })}
    </>
  );
}
