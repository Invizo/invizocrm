import { useEffect, useRef, useState } from "react";
import { MessageText } from "@/components/invizo/support/message-text";
import { messageWords } from "@/lib/support/message-format";
import styles from "../widget.module.css";

const TICK_MS = 40;
/** However long the answer, it is all out within about this many ticks. */
const MAX_TICKS = 90;

/**
 * Writes a reply out word by word. The reply is already complete and checked when it arrives: only its display
 * is paced. Screen readers get the whole text at once. `children` follow when the text is out.
 */
export function Reveal({ text, onGrow, children }: { text: string; onGrow: () => void; children?: React.ReactNode }) {
  const parts = messageWords(text);
  const total = parts.length;
  const [count, setCount] = useState(() => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? total : 1));
  const grow = useRef(onGrow);
  const done = count >= total;

  useEffect(() => {
    grow.current = onGrow;
  });
  useEffect(() => {
    if (done) return;
    const timer = window.setTimeout(() => setCount((c) => c + Math.max(1, Math.ceil(total / MAX_TICKS))), TICK_MS);
    return () => window.clearTimeout(timer);
  }, [count, done, total]);
  useEffect(() => grow.current(), [count]);

  if (done) {
    return (
      <>
        <div className={styles.text}>
          <MessageText body={text} />
        </div>
        {children}
      </>
    );
  }
  return (
    <div className={styles.text}>
      <div className={styles.srOnly}>
        <MessageText body={text} />
      </div>
      <div aria-hidden="true" inert>
        <MessageText body={parts.slice(0, count).join("")} end={<span className={styles.caret} />} />
      </div>
    </div>
  );
}
