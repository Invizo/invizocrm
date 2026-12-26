import { MessageText } from "@/components/invizo/support/message-text";
import { actWords } from "@/lib/assistant/acts";
import { FreeTimes } from "./free-times";
import { shownBody } from "@/lib/support/widget-strings";
import { Translated } from "./translated";
import styles from "../widget.module.css";
import { ArticleLink } from "./flow";
import { Homes } from "./homes";
import { Icon } from "./icons";
import { Reveal } from "./reveal";
import type { Msg, WidgetStrings } from "./shared";

function Pictures({ images }: { images: Msg["images"] }) {
  return images?.map((image) => (
    <a key={image.url} href={image.url} target="_blank" rel="noopener noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element -- a private picture behind an address that works for a minute */}
      <img src={image.url} alt={image.name} className={styles.picture} />
    </a>
  ));
}

/** An automatic message or a teammate's, with a mark beside it that tells which. */
export function FromThem({ person, children }: { person?: boolean; children: React.ReactNode }) {
  return (
    <div className={`${styles.row2} ${styles.fromBot}`}>
      <span className={person ? styles.personAvatar : styles.avatar}>{person ? Icon.person : Icon.chat}</span>
      {children}
    </div>
  );
}

type Props = {
  t: WidgetStrings;
  lang: string;
  /** Null when the first prompt already says hello. */
  greeting: string | null;
  startedAt: string;
  time: (at: string) => string;
  messages: Msg[];
  helpBase: string;
  agentTyping: boolean;
  /** What the visitor just sent, while its reply is on the way. */
  pending: string | null;
  /** A reply being written out got taller. */
  onGrow: () => void;
  /** Bot turns the visitor has already rated. */
  rated: Record<string, boolean>;
  onRate: (turnId: string, helpful: boolean) => void;
  onSolved: () => void;
  onPerson: () => void;
  /** The visitor answers a change the bot offered. */
  onConfirm: (runId: string, yes: boolean) => void;
  /** The run being answered, so its buttons stay still until the reply comes. */
  confirming?: string | null;
  /** The visitor picks one of the free times the bot offered. */
  onTime: (words: string) => void;
  /** Shown between the greeting and the messages. */
  before?: React.ReactNode;
  /** Shown after the messages. */
  children?: React.ReactNode;
};

export function Thread({
  t,
  lang,
  greeting,
  startedAt,
  time,
  messages,
  helpBase,
  agentTyping,
  pending,
  onGrow,
  rated,
  onRate,
  onSolved,
  onPerson,
  onConfirm,
  confirming,
  onTime,
  before,
  children,
}: Props) {
  const latest = pending === null ? messages.at(-1)?.id : undefined;

  /** Pages an answer rests on stay under it; whether it helped is asked of answers, not of questions the chatbot puts. */
  const meta = (m: Msg) => {
    if (m.from !== "bot" || !m.turnId) return null;
    const isAnswer = !m.confirm && !m.times && !m.act;
    const isLatest = m.id === latest;
    if (!isAnswer && !isLatest) return null;
    return (
      <div className={styles.botMeta}>
        {/* An answer often rests on several passages of one page, so each page is linked once. */}
        {[...new Map(m.sources?.filter((src) => src.link).map((src) => [src.link, src])).values()].map((src) => (
          <a key={src.link} href={src.link as string} target="_blank" rel="noopener noreferrer">
            {src.heading.split(" > ")[0]}
          </a>
        ))}
        {isAnswer ? (
          <>
            <button type="button" aria-pressed={rated[m.turnId] === true} onClick={() => onRate(m.turnId as string, true)}>
              {t.helpful}
            </button>
            <button type="button" aria-pressed={rated[m.turnId] === false} onClick={() => onRate(m.turnId as string, false)}>
              {t.notHelpful}
            </button>
          </>
        ) : null}
        {isAnswer && isLatest ? (
          <button type="button" onClick={onSolved}>
            {t.solved}
          </button>
        ) : null}
        {isLatest ? (
          <button type="button" onClick={onPerson}>
            {t.person}
          </button>
        ) : null}
      </div>
    );
  };

  const words = (m: Msg) => (m.act ? actWords(m.act, t, lang) : shownBody(m, t));
  /** What stands under the words: homes, free times, a question to answer, and where an answer came from. */
  const extras = (m: Msg) => (
    <>
      <Homes homes={m.homes} t={t} lang={lang} />
      {m.confirm ? (
        <div className={styles.choices} role="group" aria-label={words(m)}>
          {[true, false].map((yes) => (
            <button
              key={String(yes)}
              type="button"
              className={styles.choice}
              disabled={confirming === m.confirm}
              onClick={() => onConfirm(m.confirm as string, yes)}
            >
              {yes ? t.confirmYes : t.confirmNo}
            </button>
          ))}
        </div>
      ) : null}
      {/* Times are only worth pressing while they are the last thing said. */}
      {m.times?.times.length && m.id === latest ? (
        <FreeTimes times={m.times.times} timeZone={m.times.timeZone} t={t} lang={lang} onTime={onTime} />
      ) : null}
      {meta(m)}
    </>
  );

  return (
    <div className={styles.thread} aria-live="polite">
      {greeting ? (
        <FromThem>
          <div>
            <div className={`${styles.msg} ${styles.bot}`}>{greeting}</div>
            <time className={styles.time}>{time(startedAt)}</time>
          </div>
        </FromThem>
      ) : null}
      {before}
      {messages.map((m) =>
        m.from === "system" ? (
          <div key={m.id} className={styles.system}>
            {shownBody(m, t)}
          </div>
        ) : m.from === "visitor" ? (
          <div key={m.id} className={`${styles.row2} ${styles.fromMe}`}>
            <div>
              <div className={`${styles.msg} ${styles.visitor} ${m.live ? styles.popMe : ""}`}>
                {shownBody(m, t)}
                <Pictures images={m.images} />
              </div>
              <time className={`${styles.time} ${styles.timeRight}`}>{time(m.at)}</time>
            </div>
          </div>
        ) : (
          <FromThem key={m.id} person={m.from === "agent"}>
            <div>
              <div className={`${styles.msg} ${m.from === "bot" ? styles.bot : styles.agent} ${m.live ? styles.pop : ""}`}>
                {m.live && m.from === "bot" && !m.article ? (
                  <Reveal text={words(m)} onGrow={onGrow}>
                    {extras(m)}
                  </Reveal>
                ) : (
                  <>
                    {m.article ? (
                      <ArticleLink helpBase={helpBase} article={m.article} />
                    ) : (
                      <div className={styles.text}>
                        <MessageText body={words(m)} />
                      </div>
                    )}
                    <Pictures images={m.images} />
                    {extras(m)}
                  </>
                )}
              </div>
              {m.translated ? <Translated {...m.translated} /> : null}
              <time className={styles.time}>{m.from === "agent" ? `${t.teammate} · ${time(m.at)}` : time(m.at)}</time>
            </div>
          </FromThem>
        ),
      )}
      {pending !== null ? (
        <div className={`${styles.row2} ${styles.fromMe}`}>
          <div>
            <div className={`${styles.msg} ${styles.visitor} ${styles.popMe}`}>{pending}</div>
          </div>
        </div>
      ) : null}
      {agentTyping || pending !== null ? (
        <div className={agentTyping ? undefined : styles.later}>
          <FromThem person={agentTyping}>
            <div>
              <div className={`${styles.msg} ${styles.agent} ${styles.typing} ${styles.pop}`} role="status" aria-label={t.typing}>
                <span />
                <span />
                <span />
              </div>
            </div>
          </FromThem>
        </div>
      ) : null}
      {children}
    </div>
  );
}
