"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { htmlToMarkdown, partialMarkdown } from "@/lib/support/editor-markdown";
import { renderMarkdown } from "@/lib/support/markdown";
import type { Editor } from "tinymce";

/** Only what the help center can show: anything else pasted in is reduced to its text. */
const ALLOWED = "p,br,h2,h3,h4,strong/b,em/i,ul,ol,li,a[href|title],code,pre";

/** The theme of the page when the editor opens. A later change reaches the editor the next time it opens. */
function pageIsDark(): boolean {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** The page's own colors for the inside of the editor, which is a frame that cannot read them itself. */
function pageColors(): string {
  const value = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return `background: ${value("--color-shell-surface")}; color: ${value("--color-shell-text")};`;
}

async function loadTinyMce(dark: boolean) {
  const { default: tinymce } = await import("tinymce/tinymce");
  // Served from our own bundle: nothing is fetched from Tiny.
  await import("tinymce/models/dom/model");
  await import("tinymce/themes/silver/theme");
  await import("tinymce/icons/default/icons");
  await import("tinymce/plugins/lists/plugin");
  await import("tinymce/plugins/link/plugin");
  await import("tinymce/plugins/autolink/plugin");
  if (dark) {
    await import("tinymce/skins/ui/oxide-dark/skin.js");
    await import("tinymce/skins/ui/oxide-dark/content.js");
    await import("tinymce/skins/content/dark/content.js");
  } else {
    await import("tinymce/skins/ui/oxide/skin.js");
    await import("tinymce/skins/ui/oxide/content.js");
    await import("tinymce/skins/content/default/content.js");
  }
  return tinymce;
}

const TICK_MS = 40;
/** However long the draft, it is all written out within about this many ticks. */
const MAX_TICKS = 150;

type Props = {
  /** Markdown shown when the editor starts. To replace the text later, change `version`. */
  value: string;
  version: number;
  /** Whether the replacing text is written out word by word. */
  stream: boolean;
  onChange: (markdown: string) => void;
  /** The text written so far, then null once it is all there. */
  onTyping: (soFar: string | null) => void;
  labelledBy: string;
};

export function RichEditor({ value, version, stream, onChange, onTyping, labelledBy }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ value, stream, onChange, onTyping, labelledBy });
  const ready = useRef<Editor | null>(null);
  const writing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    latest.current = { value, stream, onChange, onTyping, labelledBy };
  });

  const show = useCallback((editor: Editor, markdown: string, writeOut: boolean) => {
    window.clearTimeout(timer.current);
    const finish = () => {
      editor.setContent(renderMarkdown(markdown));
      // Going back is the Undo draft button's job; the editor's own history starts here.
      editor.undoManager.clear();
      editor.setDirty(false);
      editor.mode.set("design");
      writing.current = false;
      latest.current.onTyping(null);
    };
    writing.current = true;
    const parts = markdown.split(/(?<=\s)/);
    if (!writeOut || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
    editor.mode.set("readonly");
    const step = Math.max(1, Math.ceil(parts.length / MAX_TICKS));
    const tick = (count: number) => {
      if (count >= parts.length) return finish();
      const soFar = partialMarkdown(parts.slice(0, count).join(""));
      editor.setContent(renderMarkdown(soFar));
      editor.getWin().scrollTo(0, editor.getBody().scrollHeight);
      latest.current.onTyping(soFar);
      timer.current = window.setTimeout(() => tick(count + step), TICK_MS);
    };
    tick(1);
  }, []);

  useEffect(() => {
    let editor: Editor | null = null;
    let left = false;
    const dark = pageIsDark();
    void loadTinyMce(dark)
      .then(async (tinymce) => {
        if (left || !area.current) return;
        await tinymce.init({
          target: area.current,
          // TinyMCE 8 under GPL-2.0-or-later, self-hosted.
          license_key: "gpl",
          promotion: false,
          branding: false,
          elementpath: false,
          menubar: false,
          height: 460,
          skin: dark ? "oxide-dark" : "oxide",
          skin_url: "default",
          content_css: dark ? "dark" : "default",
          content_style: `body { font-family: system-ui, sans-serif; font-size: 14px; line-height: 1.6; ${pageColors()} }`,
          iframe_aria_text: "Article body",
          plugins: "lists link autolink",
          toolbar: "blocks | bold italic inlinecode | bullist numlist | link | undo redo | removeformat",
          block_formats: "Paragraph=p; Heading=h2; Subheading=h3; Small heading=h4; Code block=pre",
          // The menu shows each format in its size and weight, in the menu's own colors.
          preview_styles: "font-family font-size font-weight font-style text-decoration",
          valid_elements: ALLOWED,
          link_target_list: false,
          // Addresses are stored as written.
          convert_urls: false,
          setup: (made) => {
            editor = made;
            made.ui.registry.addToggleButton("inlinecode", {
              icon: "sourcecode",
              tooltip: "Code",
              onAction: () => made.execCommand("mceToggleFormat", false, "code"),
              onSetup: (button) => made.formatter.formatChanged("code", (on) => button.setActive(on)).unbind,
            });
            made.on("init", () => {
              made.getContainer()?.setAttribute("aria-labelledby", latest.current.labelledBy);
              show(made, latest.current.value, false);
              ready.current = made;
              // Only the author's own changes are converted back, so opening an article never rewrites it.
              made.on("input change undo redo ExecCommand", () => {
                if (!writing.current && made.isDirty()) latest.current.onChange(htmlToMarkdown(made.getContent()));
              });
            });
          },
        });
      })
      .catch(() => setFailed(true));
    return () => {
      left = true;
      window.clearTimeout(timer.current);
      ready.current = null;
      editor?.remove();
    };
  }, [show]);

  // New text from outside, such as an AI draft. An editor still loading picks it up when it starts.
  useEffect(() => {
    if (version && ready.current) show(ready.current, latest.current.value, latest.current.stream);
  }, [version, show]);

  // Without the editor the markdown can still be written.
  if (failed)
    return (
      <textarea
        className="support-input"
        rows={18}
        aria-labelledby={labelledBy}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  return <textarea ref={area} className="support-input support-rich" rows={18} aria-labelledby={labelledBy} defaultValue="" />;
}
