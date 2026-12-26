"use client";

import { useEffect, useRef } from "react";
import styles from "../widget.module.css";

// A short built-in list keeps the chat light; the visitor's keyboard offers everything else.
const EMOJI =
  "😀 😄 😁 😅 😂 🙂 😉 😊 😍 😘 😎 🤔 🤨 😐 🙄 😏 😮 😴 😕 🙁 😢 😭 😠 😡 😳 😱 🤯 🥳 🤗 🤝 👍 👎 👌 👏 🙌 🙏 👋 💪 👀 ✅ ❌ ❓ ❗ ⚠️ 🎉 🔥 ✨ 💡 ❤️ 💔 📎 📷 📧 📱 💻 💬 ⏳ ⏰ 📅 💳 💰 🛒 📦 🚀".split(
    " ",
  );

/** A grid of emoji. Arrow keys move through it; Escape closes it. */
export function EmojiPicker({ label, onPick, onClose }: { label: string; onPick: (emoji: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector("button")?.focus();
  }, []);

  function onKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const perRow = buttons.filter((b) => b.offsetTop === buttons[0].offsetTop).length;
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: perRow, ArrowUp: -perRow } as Record<string, number>)[event.key];
    if (!step) return;
    event.preventDefault();
    buttons[at + step]?.focus();
  }

  return (
    <div ref={ref} className={styles.emoji} role="group" aria-label={label} onKeyDown={onKey}>
      {EMOJI.map((emoji) => (
        <button key={emoji} type="button" onClick={() => onPick(emoji)}>
          {emoji}
        </button>
      ))}
    </div>
  );
}
