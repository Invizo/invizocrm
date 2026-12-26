import { useId, useState } from "react";
import { stringsFor } from "@/lib/support/widget-strings";
import styles from "../widget.module.css";

/** Under a reply that was translated, worded in the language it was translated into where the window has it. */
export function Translated({ original, language }: { original: string; language: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const words = stringsFor(language);
  return (
    <div className={styles.translated} lang={words.language}>
      <span>{words.strings.translatedMark}</span>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
        {open ? words.strings.hideOriginal : words.strings.showOriginal}
      </button>
      <div id={id} className={styles.original} hidden={!open} lang="">
        {original}
      </div>
    </div>
  );
}
