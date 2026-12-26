"use client";

import type { RefObject } from "react";
import { Bold, Link2, List } from "lucide-react";
import { useT } from "@/lib/i18n/client";

const ICON = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;

type Edit = { text: string; from: number; to: number };

/** Puts bold marks around the chosen words, or empty ones with the cursor between them. */
export function boldEdit(text: string, from: number, to: number): Edit {
  return { text: `${text.slice(0, from)}**${text.slice(from, to)}**${text.slice(to)}`, from: from + 2, to: to + 2 };
}

/** Makes every chosen line a list item. */
export function listEdit(text: string, from: number, to: number): Edit {
  const start = text.lastIndexOf("\n", from - 1) + 1;
  const items = text
    .slice(start, to)
    .split("\n")
    .map((line) => (/^\s*[-*•]\s/.test(line) ? line : `- ${line}`))
    .join("\n");
  return { text: `${text.slice(0, start)}${items}${text.slice(to)}`, from: start + items.length, to: start + items.length };
}

/** Turns the chosen words into a link and selects the part where the address goes. */
export function linkEdit(text: string, from: number, to: number, words: string): Edit {
  const label = text.slice(from, to) || words;
  const at = from + label.length + 3;
  return { text: `${text.slice(0, from)}[${label}](https://)${text.slice(to)}`, from: at, to: at + "https://".length };
}

/** Bold, list and link for the reply box. The marks stay visible, because visitors' chat windows turn them into the real thing. */
export function ComposerFormat({
  text,
  input,
  onText,
}: {
  text: string;
  input: RefObject<HTMLTextAreaElement | null>;
  onText: (text: string) => void;
}) {
  const t = useT("support");

  function apply(edit: (text: string, from: number, to: number) => Edit) {
    const box = input.current;
    if (!box) return;
    const next = edit(text, box.selectionStart, box.selectionEnd);
    onText(next.text);
    requestAnimationFrame(() => {
      box.focus();
      box.setSelectionRange(next.from, next.to);
    });
  }

  return (
    <>
      <button
        type="button"
        className="shell-icon-btn"
        data-variant="ghost"
        aria-label={t("fmtBold")}
        title={t("fmtBold")}
        onClick={() => apply(boldEdit)}
      >
        <Bold {...ICON} />
      </button>
      <button
        type="button"
        className="shell-icon-btn"
        data-variant="ghost"
        aria-label={t("fmtList")}
        title={t("fmtList")}
        onClick={() => apply(listEdit)}
      >
        <List {...ICON} />
      </button>
      <button
        type="button"
        className="shell-icon-btn"
        data-variant="ghost"
        aria-label={t("fmtLink")}
        title={t("fmtLink")}
        onClick={() => apply((whole, from, to) => linkEdit(whole, from, to, t("fmtLinkWords")))}
      >
        <Link2 {...ICON} />
      </button>
    </>
  );
}
