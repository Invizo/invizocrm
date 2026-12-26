"use client";

import { directionOf } from "@/lib/i18n/locales";
import { useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { chatAccent } from "@/lib/support/widget-accent";
import { replyHintFor, WIDGET_STRINGS, type WidgetLanguage } from "@/lib/support/widget-strings";
import type { PublicTeam } from "@/lib/support/widget-team";
import styles from "./widget.module.css";
import { Composer } from "./widget/composer";
import { Header } from "./widget/header";
import { RatingForm } from "./widget/prompts";
import type { Msg } from "./widget/shared";
import { Thread } from "./widget/thread";
import { TopBar } from "./widget/top-bar";

type Props = {
  accent: string;
  title: string;
  greeting: string;
  lang: WidgetLanguage;
  patterned: boolean;
  /** Minutes of the website's usual first reply. */
  replyMinutes: number;
  team: PublicTeam;
};

const nothing = () => undefined;
const STATES = [
  ["opens", "widgetStateOpens", "widgetPreviewAriaOpens"],
  ["chat", "widgetStateChat", "widgetPreviewAriaChat"],
  ["rating", "widgetStateRating", "widgetPreviewAriaRating"],
] as const;
type State = (typeof STATES)[number][0];

/**
 * The chat window as visitors get it, drawn from the form's unsaved values with the window's own parts.
 * It is a picture: nothing in it can be clicked, and nothing is sent.
 */
export function WidgetPreview({ accent, title, greeting, lang, patterned, replyMinutes, team }: Props) {
  // The header is tall when the window opens and one line once a conversation has started.
  const [state, setState] = useState<State>("opens");
  const chatting = state !== "opens";
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [startedAt] = useState(() => new Date().toISOString());
  const t = WIDGET_STRINGS[lang];
  const a = useT("supportAdmin");
  const colors = chatAccent(accent);
  const sample: Msg[] = chatting
    ? [
        { id: "sample-question", from: "visitor", body: "Is this home still available?", at: startedAt },
        { id: "sample-answer", from: "agent", body: "Yes, it is. Would you like to see it this week?", at: startedAt },
      ]
    : [];

  return (
    <div className="support-preview-window">
      <div className="shell-segment" role="group" aria-label={a("widgetPreviewState")}>
        {STATES.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={state === id} onClick={() => setState(id)}>
            {a(label)}
          </button>
        ))}
      </div>
      <div
        className="support-preview-frame"
        role="img"
        aria-label={a(STATES.find(([id]) => id === state)?.[2] ?? "widgetPreviewAriaOpens", { title })}
      >
        <div
          inert
          className={styles.root}
          lang={lang}
          dir={directionOf(lang)}
          style={
            {
              height: "100%",
              "--chat-accent": colors.accent,
              "--chat-on-accent": colors.onAccent,
              "--chat-accent-text": colors.accentText,
              "--chat-accent-deep": colors.accentDeep,
            } as React.CSSProperties
          }
        >
          <TopBar
            t={t}
            view="messages"
            onView={nothing}
            helpBase="#"
            onClose={nothing}
            hasConversation={chatting}
            onPerson={nothing}
            onSolved={nothing}
            patterned={patterned}
          >
            <Header t={t} lang={lang} title={title} replyHint={replyHintFor(lang, replyMinutes)} team={team} compact={chatting} />
          </TopBar>
          <div className={styles.scroll}>
            <Thread
              t={t}
              lang={lang}
              greeting={greeting}
              startedAt={startedAt}
              time={() => t.justNow}
              messages={sample}
              helpBase="#"
              agentTyping={false}
              pending={null}
              onGrow={nothing}
              rated={{}}
              onConfirm={nothing}
              onTime={nothing}
              onRate={nothing}
              onSolved={nothing}
              onPerson={nothing}
            >
              {state === "rating" ? (
                <RatingForm
                  t={t}
                  done={false}
                  value={null}
                  onValue={nothing}
                  comment=""
                  onComment={nothing}
                  onSubmit={nothing}
                  onSkip={nothing}
                />
              ) : null}
            </Thread>
          </div>
          <Composer
            t={t}
            hidden={false}
            text=""
            onText={nothing}
            placeholder={t.placeholder}
            locked={false}
            busy={false}
            file={null}
            onFile={nothing}
            onRemoveFile={nothing}
            inputRef={inputRef}
            fileRef={fileRef}
            onSubmit={nothing}
          />
        </div>
      </div>
    </div>
  );
}
