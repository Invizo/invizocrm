import { useEffect, useRef } from "react";
import styles from "../widget.module.css";
import { Icon } from "./icons";
import { FromThem } from "./thread";
import type { Article, PrechatField, Rating, WidgetStrings } from "./shared";

type Values = Record<string, string>;
export type Privacy = { text: string; url: string | null };
export type Details = { name: string; email: string; phone: string; wantsCall: boolean; fields: Values };

/** What each well-known field is, so the browser can fill it and phones show the right keyboard. */
const KNOWN: Record<string, { type: string; autoComplete: string }> = {
  name: { type: "text", autoComplete: "name" },
  email: { type: "email", autoComplete: "email" },
  phone: { type: "tel", autoComplete: "tel" },
};

function Fields({ fields, values, onChange }: { fields: PrechatField[]; values: Values; onChange: (values: Values) => void }) {
  return fields.map((f) => (
    <label key={f.key} className={styles.field}>
      {f.label}
      <input
        className={styles.input}
        type={KNOWN[f.key]?.type ?? "text"}
        autoComplete={KNOWN[f.key]?.autoComplete}
        required={f.required}
        maxLength={200}
        value={values[f.key] ?? ""}
        onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
      />
    </label>
  ));
}

/** Stands right where a visitor gives their details. */
export function PrivacyNote({ t, privacy }: { t: WidgetStrings; privacy: Privacy }) {
  return (
    <p className={styles.privacy}>
      {privacy.text}
      {privacy.url ? (
        <>
          {" "}
          <a href={privacy.url} target="_blank" rel="noopener noreferrer">
            {t.privacyLink}
          </a>
        </>
      ) : null}
    </p>
  );
}

/** Details this website needs before it answers. The question is already written and goes out with them. */
export function StartForm({
  t,
  fields,
  values,
  onValues,
  privacy,
  error,
  busy,
  onSubmit,
}: {
  t: WidgetStrings;
  fields: PrechatField[];
  values: Values;
  onValues: (values: Values) => void;
  privacy: Privacy;
  error: string | null;
  busy: boolean;
  onSubmit: (event: React.FormEvent) => void;
}) {
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => box.current?.querySelector("input")?.focus(), []);
  return (
    <FromThem>
      <div className={styles.promptWrap}>
        <div className={`${styles.msg} ${styles.bot}`}>{t.tellUs}</div>
        <form ref={box} className={styles.prompt} onSubmit={onSubmit}>
          <Fields fields={fields} values={values} onChange={onValues} />
          <PrivacyNote t={t} privacy={privacy} />
          {error ? (
            <p role="alert" className={styles.formError}>
              {error}
            </p>
          ) : null}
          <button type="submit" className={`${styles.btn} ${styles.primary}`} disabled={busy}>
            {t.startChat}
          </button>
        </form>
      </div>
    </FromThem>
  );
}

/** After the first message: a name, a way to reach them, and whether they want a call. All of it can be skipped. */
export function DetailsForm({
  t,
  fields,
  value,
  onChange,
  privacy,
  error,
  busy,
  onSubmit,
  onGuest,
}: {
  t: WidgetStrings;
  fields: PrechatField[];
  value: Details;
  onChange: (value: Details) => void;
  privacy: Privacy;
  error: string | null;
  busy: boolean;
  onSubmit: (event: React.FormEvent) => void;
  onGuest: () => void;
}) {
  const set = (part: Partial<Details>) => onChange({ ...value, ...part });
  return (
    <FromThem>
      <div className={styles.promptWrap}>
        <div className={`${styles.msg} ${styles.bot}`}>{t.detailsAsk}</div>
        <form className={styles.prompt} noValidate onSubmit={onSubmit}>
          <label className={styles.field}>
            {t.fieldName}
            <input
              className={styles.input}
              autoComplete="name"
              maxLength={120}
              value={value.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label className={styles.field}>
            {t.offlineEmail}
            <input
              className={styles.input}
              type="email"
              autoComplete="email"
              maxLength={200}
              value={value.email}
              onChange={(e) => set({ email: e.target.value })}
            />
          </label>
          <label className={styles.field}>
            {t.fieldPhone}
            <input
              className={styles.input}
              type="tel"
              autoComplete="tel"
              maxLength={60}
              value={value.phone}
              onChange={(e) => set({ phone: e.target.value })}
            />
          </label>
          <Fields fields={fields.filter((f) => !KNOWN[f.key])} values={value.fields} onChange={(next) => set({ fields: next })} />
          <label className={styles.check}>
            <input type="checkbox" checked={value.wantsCall} onChange={(e) => set({ wantsCall: e.target.checked })} />
            {t.callMe}
          </label>
          <PrivacyNote t={t} privacy={privacy} />
          {error ? (
            <p role="alert" className={styles.formError}>
              {error}
            </p>
          ) : null}
          <button type="submit" className={`${styles.btn} ${styles.primary}`} disabled={busy}>
            {t.saveDetails}
          </button>
          <button type="button" className={styles.guest} onClick={onGuest}>
            {t.notNow}
          </button>
        </form>
      </div>
    </FromThem>
  );
}

/** Outside business hours: leave a message, answered by email. */
export function AwayForm({
  t,
  privacy,
  fields,
  values,
  onValues,
  askEmail,
  email,
  onEmail,
  message,
  onMessage,
  busy,
  onSubmit,
}: {
  t: WidgetStrings;
  privacy: Privacy;
  fields: PrechatField[];
  values: Values;
  onValues: (values: Values) => void;
  askEmail: boolean;
  email: string;
  onEmail: (email: string) => void;
  message: string;
  onMessage: (message: string) => void;
  busy: boolean;
  onSubmit: (event: React.FormEvent) => void;
}) {
  return (
    <FromThem>
      <div className={styles.promptWrap}>
        <div className={`${styles.msg} ${styles.bot}`}>{t.offlineTitle}</div>
        <form className={styles.prompt} onSubmit={onSubmit}>
          <Fields fields={fields.filter((f) => f.key !== "email")} values={values} onChange={onValues} />
          {askEmail ? (
            <label className={styles.field}>
              {t.offlineEmail}
              <input
                className={styles.input}
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => onEmail(e.target.value)}
              />
            </label>
          ) : null}
          <label className={styles.field}>
            {t.offlineMessage}
            <textarea
              className={`${styles.input} ${styles.area}`}
              required
              rows={4}
              maxLength={2000}
              value={message}
              onChange={(e) => onMessage(e.target.value)}
            />
          </label>
          <PrivacyNote t={t} privacy={privacy} />
          <button type="submit" className={`${styles.btn} ${styles.primary}`} disabled={busy}>
            {t.offlineSend}
          </button>
        </form>
      </div>
    </FromThem>
  );
}

export function Suggestions({
  t,
  articles,
  helpBase,
  online,
  onSolved,
  onPerson,
}: {
  t: WidgetStrings;
  articles: Article[];
  helpBase: string;
  online: boolean;
  onSolved: () => void;
  onPerson: () => void;
}) {
  return (
    <div className={styles.articles}>
      <p>{t.articlesHelp}</p>
      {articles.map((a) => (
        <div key={a.id}>
          <a href={`${helpBase}/articles/${a.slug}`} target="_blank" rel="noopener noreferrer">
            {a.title}
          </a>
          <p>{a.snippet}</p>
        </div>
      ))}
      <div className={styles.row}>
        <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={onSolved}>
          {t.solved}
        </button>
        <button type="button" className={styles.btn} onClick={onPerson}>
          {t.person}
        </button>
      </div>
      {!online ? <p>{t.teamOffline}</p> : null}
    </div>
  );
}

export function RatingForm({
  t,
  done,
  value,
  onValue,
  comment,
  onComment,
  onSubmit,
  onSkip,
}: {
  t: WidgetStrings;
  done: boolean;
  value: Rating | null;
  onValue: (value: Rating) => void;
  comment: string;
  onComment: (comment: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onSkip: () => void;
}) {
  if (done) return <div className={styles.system}>{t.rateThanks}</div>;
  const choices: [Rating, string, React.ReactNode][] = [
    ["happy", t.rateHappy, Icon.smile],
    ["neutral", t.rateNeutral, Icon.meh],
    ["unhappy", t.rateUnhappy, Icon.frown],
  ];
  return (
    <form className={styles.rating} onSubmit={onSubmit}>
      <p className={styles.ratingTitle}>{t.rateTitle}</p>
      <div className={styles.moods} role="group" aria-label={t.rateTitle}>
        {choices.map(([choice, label, face]) => (
          <button
            key={choice}
            type="button"
            aria-pressed={value === choice}
            className={styles.mood}
            data-mood={choice}
            onClick={() => onValue(choice)}
          >
            {face}
            <span>{label}</span>
          </button>
        ))}
      </div>
      {value ? (
        <label className={styles.field}>
          {t.rateComment}
          <textarea
            className={`${styles.input} ${styles.area}`}
            rows={2}
            maxLength={1000}
            value={comment}
            onChange={(e) => onComment(e.target.value)}
          />
        </label>
      ) : null}
      <div className={styles.ratingActions}>
        <button type="button" className={styles.quietBtn} onClick={onSkip}>
          {t.rateSkip}
        </button>
        <button type="submit" className={`${styles.btn} ${styles.primary} ${styles.pill}`} disabled={!value}>
          {t.rateSend}
        </button>
      </div>
    </form>
  );
}

/** A hand-over outside business hours needs an address to reply to. */
export function ReplyAddress({
  t,
  email,
  onEmail,
  onSend,
}: {
  t: WidgetStrings;
  email: string;
  onEmail: (email: string) => void;
  onSend: () => void;
}) {
  return (
    <form
      className={styles.row}
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <input
        className={styles.input}
        type="email"
        required
        value={email}
        onChange={(e) => onEmail(e.target.value)}
        placeholder={t.enterEmail}
        aria-label={t.offlineEmail}
      />
      <button type="submit" className={`${styles.btn} ${styles.primary}`}>
        {t.sendShort}
      </button>
    </form>
  );
}
