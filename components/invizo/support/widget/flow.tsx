import { MessageText } from "@/components/invizo/support/message-text";
import { actWords } from "@/lib/assistant/acts";
import { shownBody } from "@/lib/support/widget-strings";
import type { FlowSaid, FlowWaiting } from "@/lib/support-flows/runtime";
import styles from "../widget.module.css";
import { FreeTimes } from "./free-times";
import { Homes } from "./homes";
import { PrivacyNote, type Privacy } from "./prompts";
import { FromThem } from "./thread";
import type { WidgetStrings } from "./shared";

/** What a flow says before the visitor has done anything; nothing of it is stored yet. */
export function FlowSays({ says, helpBase, t, lang }: { says: FlowSaid[]; helpBase: string; t: WidgetStrings; lang: string }) {
  return says.map((said, index) => (
    <FromThem key={index}>
      <div className={`${styles.msg} ${styles.bot}`}>
        {said.article ? (
          <ArticleLink helpBase={helpBase} article={said.article} />
        ) : (
          <div className={styles.text}>
            <MessageText body={said.act ? actWords(said.act, t, lang) : shownBody({ from: "bot", body: said.text }, t)} />
          </div>
        )}
      </div>
      <Homes homes={said.homes} t={t} lang={lang} />
    </FromThem>
  ));
}

export function ArticleLink({ helpBase, article }: { helpBase: string; article: { title: string; slug: string } }) {
  return (
    <a className={styles.articleLink} href={`${helpBase}/articles/${article.slug}`} target="_blank" rel="noopener noreferrer">
      {article.title}
    </a>
  );
}

const CONTACT_DETAILS = ["email", "phone", "name", "contact"];

/** What to press at the step a flow is waiting at. A person is offered at every step, so nobody is held in a flow. */
export function FlowStep({
  t,
  lang,
  step,
  privacy,
  disabled,
  onChoose,
  onPerson,
}: {
  t: WidgetStrings;
  lang: string;
  step: FlowWaiting;
  privacy: Privacy;
  disabled: boolean;
  /** `words` are what the visitor says by pressing it. */
  onChoose: (optionId: string, words: string) => void;
  onPerson: () => void;
}) {
  const options =
    step.kind === "buttons"
      ? step.options
      : step.kind === "confirm"
        ? [
            { id: "yes", label: t.confirmYes },
            { id: "no", label: t.confirmNo },
          ]
        : [];
  return (
    <>
      {step.kind === "ask" && CONTACT_DETAILS.includes(step.detail) ? <PrivacyNote t={t} privacy={privacy} /> : null}
      {step.kind === "times" ? (
        <FreeTimes
          times={step.times}
          timeZone={step.timeZone}
          t={t}
          lang={lang}
          disabled={disabled}
          onTime={(words, time) => onChoose(time, words)}
        />
      ) : null}
      <div
        className={styles.choices}
        role={options.length ? "group" : undefined}
        aria-label={options.length ? t.chooseOne : undefined}
      >
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={styles.choice}
            disabled={disabled}
            onClick={() => onChoose(option.id, option.label)}
          >
            {option.label}
          </button>
        ))}
        <button type="button" className={styles.guest} disabled={disabled} onClick={onPerson}>
          {t.person}
        </button>
      </div>
    </>
  );
}
