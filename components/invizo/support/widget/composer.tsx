"use client";

import { useEffect, useRef, useState } from "react";
import styles from "../widget.module.css";
import { EmojiPicker } from "./emoji";
import { Icon } from "./icons";
import { IMAGE_TYPES, MAX_MESSAGE, type WidgetStrings } from "./shared";

type Props = {
  t: WidgetStrings;
  hidden: boolean;
  text: string;
  onText: (value: string) => void;
  placeholder: string;
  locked: boolean;
  busy: boolean;
  file: File | null;
  onFile: (file: File | undefined) => void;
  onRemoveFile: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  fileRef: React.RefObject<HTMLInputElement | null>;
  onSubmit: (event: React.FormEvent) => void;
};

export function Composer({
  t,
  hidden,
  text,
  onText,
  placeholder,
  locked,
  busy,
  file,
  onFile,
  onRemoveFile,
  inputRef,
  fileRef,
  onSubmit,
}: Props) {
  const [picking, setPicking] = useState(false);
  const emojiButtonRef = useRef<HTMLButtonElement>(null);
  const open = picking && !locked;

  // The box grows with what is written, up to the height set in the stylesheet.
  useEffect(() => {
    const box = inputRef.current;
    if (!box || hidden) return;
    box.style.height = "auto";
    // The embed keeps the frame hidden until it is opened, and a hidden box measures nothing.
    if (box.scrollHeight) box.style.height = `${box.scrollHeight}px`;
  }, [text, hidden, inputRef]);

  function onKey(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  // A copied screenshot or image file is attached, as if it had been picked with the clip.
  // Copied text that also carries a picture (spreadsheet cells) stays a text paste.
  function onPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (busy) return;
    const data = event.clipboardData;
    const pasted =
      Array.from(data.files)[0] ??
      Array.from(data.items)
        .find((item) => item.kind === "file")
        ?.getAsFile();
    if (!pasted || data.getData("text/plain")) return;
    event.preventDefault();
    onFile(pasted);
  }

  function insert(emoji: string) {
    const box = inputRef.current;
    const start = box?.selectionStart ?? text.length;
    const end = box?.selectionEnd ?? text.length;
    const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
    setPicking(false);
    if (next.length <= MAX_MESSAGE) onText(next);
    // Back to the box, with the cursor after what was inserted.
    window.requestAnimationFrame(() => {
      box?.focus();
      const at = Math.min(start + emoji.length, box?.value.length ?? 0);
      box?.setSelectionRange(at, at);
    });
  }

  return (
    <form
      className={styles.composer}
      onSubmit={(event) => {
        setPicking(false);
        onSubmit(event);
      }}
      hidden={hidden}
    >
      {file ? (
        <div className={styles.attached}>
          <span>{file.name}</span>
          <button type="button" className={styles.btn} onClick={onRemoveFile} disabled={busy}>
            {t.remove}
          </button>
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        className={styles.composerInput}
        rows={2}
        value={text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={onKey}
        onPaste={onPaste}
        placeholder={placeholder}
        aria-label={t.messageLabel}
        maxLength={MAX_MESSAGE}
        disabled={locked}
      />
      <div className={styles.tools}>
        <button
          ref={emojiButtonRef}
          type="button"
          className={styles.tool}
          aria-label={t.insertEmoji}
          aria-expanded={open}
          onClick={() => setPicking((was) => !was)}
          disabled={locked}
        >
          {Icon.smile}
        </button>
        <label className={styles.tool} title={t.attachImage}>
          {Icon.clip}
          <input
            ref={fileRef}
            type="file"
            accept={IMAGE_TYPES.join(",")}
            onChange={(e) => onFile(e.target.files?.[0])}
            aria-label={t.attachImage}
            disabled={busy || locked}
          />
        </label>
        <button
          type="submit"
          disabled={busy || locked || (!text.trim() && !file)}
          className={`${styles.tool} ${styles.send}`}
          aria-label={t.send}
        >
          {Icon.send}
        </button>
      </div>
      {open ? (
        <>
          <button
            type="button"
            className={styles.menuScrim}
            aria-label={t.closeMenu}
            tabIndex={-1}
            onClick={() => setPicking(false)}
          />
          <EmojiPicker
            label={t.emoji}
            onPick={insert}
            onClose={() => {
              setPicking(false);
              emojiButtonRef.current?.focus();
            }}
          />
        </>
      ) : null}
    </form>
  );
}
