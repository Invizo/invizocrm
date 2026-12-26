"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";

type Question = { message: string; action?: string; keep?: string; danger: boolean; resolve: (yes: boolean) => void };

let show: ((question: Question) => void) | null = null;

/**
 * Asks before something that cannot be undone, in the panel's own dialog instead of the browser's pop-up. `action` is
 * the word on the button ("Delete"), `keep` the other one where "Cancel" could mean both. Text up to the first question mark becomes the heading, the rest explains it.
 */
export function askFirst(message: string, action?: string, tone: "danger" | "plain" = "danger", keep?: string): Promise<boolean> {
  if (!show) return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => show?.({ message, action, keep, danger: tone === "danger", resolve }));
}

/** Rendered once by each signed-in shell. */
export function ConfirmHost() {
  const t = useT("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<Question | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);

  useEffect(() => {
    show = (next) => {
      pending.current?.resolve(false);
      pending.current = next;
      setQuestion(next);
    };
    return () => {
      show = null;
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, []);

  useEffect(() => {
    if (question && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [question]);

  const answer = (yes: boolean) => {
    dialog.current?.close();
    pending.current?.resolve(yes);
    pending.current = null;
    setQuestion(null);
  };

  const cut = question ? question.message.indexOf("?") + 1 : 0;
  const title = question ? (cut > 0 ? question.message.slice(0, cut) : question.message) : "";
  const rest = question && cut > 0 ? question.message.slice(cut).trim() : "";
  return (
    <dialog
      ref={dialog}
      className="ui-dialog"
      aria-labelledby="ask-first-title"
      onCancel={(event) => {
        event.preventDefault();
        answer(false);
      }}
    >
      {question ? (
        <div className="ui-dialog-body">
          <h2 id="ask-first-title" style={{ overflowWrap: "anywhere" }}>
            {title}
          </h2>
          {rest ? <p style={{ overflowWrap: "anywhere" }}>{rest}</p> : null}
          <div className="ui-actions" data-align="end">
            <button type="button" className="shell-btn" onClick={() => answer(false)}>
              {question.keep ?? t("cancel")}
            </button>
            <button
              type="button"
              className="shell-btn"
              data-variant={question.danger ? "danger" : "primary"}
              onClick={() => answer(true)}
            >
              {question.action ?? t("goAhead")}
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
