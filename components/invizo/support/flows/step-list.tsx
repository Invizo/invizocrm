"use client";

import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import {
  CLOSING,
  DETAILS,
  MAX_BUTTONS,
  MAX_DEPTH,
  MIN_BUTTONS,
  PRIORITIES,
  type Detail,
  type HomesStep,
  type Step,
  type StepType,
} from "@/lib/support-flows/definition";
import { useT } from "@/lib/i18n/client";
import { blankStep, moved, newId } from "@/lib/support-flows/draft";

type Articles = { id: string; title: string }[];
type Props = {
  steps: Step[];
  onChange: (steps: Step[]) => void;
  articles: Articles;
  /** How many button steps this list already sits inside. */ depth: number;
  /** The translated name of the button this list sits under, null at the top. Names steps for screen readers. */ parent:
    string | null;
  problemId: string | null;
  /** How many visitors were left at each step, by step id. */ stops: Record<string, number>;
};

const PRIORITY_KEYS = {
  LOW: "flowPriorityLow",
  NORMAL: "flowPriorityNormal",
  HIGH: "flowPriorityHigh",
  URGENT: "flowPriorityUrgent",
} as const;
const STEP_KEYS = {
  message: "flowStepMessage",
  buttons: "flowStepButtons",
  ask: "flowStepAsk",
  article: "flowStepArticle",
  homes: "flowStepHomes",
  viewing: "flowStepViewing",
  valuation: "flowStepValuation",
  bot: "flowStepBot",
  person: "flowStepPerson",
  end: "flowStepEnd",
} as const satisfies Record<StepType, string>;
const DETAIL_KEYS = {
  email: "flowAnswerEmail",
  phone: "flowAnswerPhone",
  name: "flowAnswerName",
  answer: "flowAnswerShort",
} as const satisfies Record<Detail, string>;

export function StepList({ steps, onChange, articles, depth, parent, problemId, stops }: Props) {
  const t = useT("supportAdmin");
  const last = steps.at(-1);
  const closed = last && CLOSING.includes(last.type);
  const set = (index: number, step: Step) => onChange(steps.map((s, i) => (i === index ? step : s)));

  return (
    <div className="support-flow-steps">
      {steps.length ? (
        <ol>
          {steps.map((step, index) => {
            const name = parent ? t("flowSubStep", { parent, n: index + 1 }) : t("flowStepN", { n: index + 1 });
            return (
              <li key={step.id} className="support-flow-step" data-problem={problemId === step.id ? "true" : undefined}>
                <div className="support-flow-step-head">
                  <span>
                    <strong>{t("flowStepHead", { name, type: t(STEP_KEYS[step.type]) })}</strong>
                    {stops[step.id] ? (
                      <span className="support-flow-left">{t("flowLeftHere", { count: stops[step.id] })}</span>
                    ) : null}
                  </span>
                  <span className="support-btn-row">
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={index === 0}
                      aria-label={t("flowMoveUp", { name })}
                      onClick={() => onChange(moved(steps, index, -1))}
                    >
                      {t("flowUp")}
                    </button>
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={index === steps.length - 1}
                      aria-label={t("flowMoveDown", { name })}
                      onClick={() => onChange(moved(steps, index, 1))}
                    >
                      {t("flowDown")}
                    </button>
                    <button
                      type="button"
                      className="shell-btn"
                      aria-label={t("flowRemoveAria", { name })}
                      onClick={() => onChange(steps.filter((_, i) => i !== index))}
                    >
                      {t("flowRemove")}
                    </button>
                  </span>
                </div>
                <StepFields
                  step={step}
                  name={name}
                  onChange={(next) => set(index, next)}
                  articles={articles}
                  depth={depth}
                  problemId={problemId}
                  stops={stops}
                />
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="support-muted">{t("flowNoSteps")}</p>
      )}
      {closed ? (
        <p className="support-muted">{t("flowNothingAfter", { type: t(STEP_KEYS[last.type]) })}</p>
      ) : (
        <select
          className="shell-select"
          aria-label={t("flowAddAfter", { where: parent ? t("flowSubStepBare", { parent }) : t("flowLastStep") })}
          value=""
          onChange={(e) => e.target.value && onChange([...steps, blankStep(e.target.value as StepType)])}
        >
          <option value="">{t("flowAddStep")}</option>
          {(Object.keys(STEP_KEYS) as StepType[])
            .filter((type) => type !== "buttons" || depth < MAX_DEPTH)
            .map((type) => (
              <option key={type} value={type}>
                {t(STEP_KEYS[type])}
              </option>
            ))}
        </select>
      )}
    </div>
  );
}

function StepFields({
  step,
  name,
  onChange,
  articles,
  depth,
  problemId,
  stops,
}: {
  step: Step;
  name: string;
  onChange: (step: Step) => void;
  articles: Articles;
  depth: number;
  problemId: string | null;
  stops: Record<string, number>;
}) {
  const t = useT("supportAdmin");
  const text =
    "text" in step ? (
      <label className="support-field">
        {t(step.type === "ask" ? "flowQuestion" : "flowMessage")}
        <textarea
          className="support-input"
          rows={2}
          maxLength={600}
          value={step.text}
          onChange={(e) => onChange({ ...step, text: e.target.value })}
        />
      </label>
    ) : null;

  switch (step.type) {
    case "message":
      return text;
    case "ask":
      return (
        <>
          {text}
          <label className="support-field">
            {t("flowAnswerExpected")}
            <select
              className="shell-select"
              value={step.detail}
              onChange={(e) => onChange({ ...step, detail: e.target.value as Detail })}
            >
              {DETAILS.map((detail) => (
                <option key={detail} value={detail}>
                  {t(DETAIL_KEYS[detail])}
                </option>
              ))}
            </select>
          </label>
        </>
      );
    case "article":
      return articles.length || step.articleId ? (
        <label className="support-field">
          {t("flowPublishedArticle")}
          <select
            className="shell-select"
            value={step.articleId}
            onChange={(e) => onChange({ ...step, articleId: e.target.value })}
          >
            <option value="">{t("flowChooseArticle")}</option>
            {step.articleId && !articles.some((a) => a.id === step.articleId) ? (
              <option value={step.articleId}>{t("flowArticleGone")}</option>
            ) : null}
            {articles.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="support-muted">{t("flowNoArticles")}</p>
      );
    case "homes":
      return (
        <>
          {text}
          <HomesFields step={step} onChange={onChange} />
        </>
      );
    case "viewing":
      return (
        <>
          {text}
          <p className="support-muted">{t("flowViewingNote")}</p>
        </>
      );
    case "valuation":
      return (
        <>
          {text}
          <p className="support-muted">{t("flowValuationNote")}</p>
        </>
      );
    case "person":
      return (
        <div className="support-pair">
          <label className="support-field">
            {t("flowPriority")}
            <select
              className="shell-select"
              value={step.priority ?? ""}
              onChange={(e) => onChange({ ...step, priority: (e.target.value || null) as (typeof PRIORITIES)[number] | null })}
            >
              <option value="">{t("flowPriorityKeep")}</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {t(PRIORITY_KEYS[p])}
                </option>
              ))}
            </select>
          </label>
          <label className="support-field">
            {t("flowTag")}
            <input
              className="support-input"
              maxLength={32}
              value={step.tag ?? ""}
              onChange={(e) => onChange({ ...step, tag: e.target.value || null })}
            />
          </label>
        </div>
      );
    case "bot":
      return <p className="support-muted">{t("flowBotNote")}</p>;
    case "end":
      return <p className="support-muted">{t("flowEndNote")}</p>;
    case "buttons":
      return (
        <>
          {text}
          {step.options.map((option, index) => {
            const button = t("flowButtonOf", { parent: name, n: index + 1 });
            const change = (next: Partial<typeof option>) =>
              onChange({ ...step, options: step.options.map((o, i) => (i === index ? { ...o, ...next } : o)) });
            return (
              <fieldset key={option.id} className="support-flow-branch">
                <legend className="sr-only">{button}</legend>
                <div className="support-flow-option">
                  <label className="support-field support-grow">
                    {t("flowButtonLabel", { n: index + 1 })}
                    <input
                      className="support-input"
                      maxLength={40}
                      value={option.label}
                      onChange={(e) => change({ label: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="shell-btn"
                    disabled={step.options.length <= MIN_BUTTONS}
                    aria-label={t("flowRemoveAria", { name: button })}
                    onClick={() => onChange({ ...step, options: step.options.filter((_, i) => i !== index) })}
                  >
                    {t("flowRemoveButton")}
                  </button>
                </div>
                <label className="support-check">
                  <input
                    type="checkbox"
                    checked={Boolean(option.restart)}
                    onChange={(e) => change({ restart: e.target.checked })}
                  />{" "}
                  {t("flowRestart")}
                </label>
                {option.restart ? null : (
                  <StepList
                    steps={option.steps}
                    onChange={(steps) => change({ steps })}
                    articles={articles}
                    depth={depth + 1}
                    parent={button}
                    problemId={problemId}
                    stops={stops}
                  />
                )}
              </fieldset>
            );
          })}
          {step.options.length < MAX_BUTTONS ? (
            <button
              type="button"
              className="shell-btn support-flow-add"
              onClick={() => onChange({ ...step, options: [...step.options, { id: newId(), label: "", steps: [] }] })}
            >
              {t("flowAddButton")}
            </button>
          ) : null}
        </>
      );
  }
}

function HomesFields({ step, onChange }: { step: HomesStep; onChange: (step: HomesStep) => void }) {
  const t = useT("supportAdmin");
  const { currency } = useWorkspace();
  const number = (typed: string, most: number) => (typed === "" ? null : Math.min(Math.max(Math.trunc(Number(typed)), 0), most));
  return (
    <>
      <div className="support-pair">
        <label className="support-field">
          {t("flowHomesPurpose")}
          <select
            className="shell-select"
            value={step.purpose ?? ""}
            onChange={(e) => onChange({ ...step, purpose: (e.target.value || null) as HomesStep["purpose"] })}
          >
            <option value="">{t("flowHomesAnyPurpose")}</option>
            <option value="SALE">{t("flowHomesSale")}</option>
            <option value="RENT">{t("flowHomesRent")}</option>
          </select>
        </label>
        <label className="support-field">
          {t("flowHomesArea")}
          <input
            className="support-input"
            maxLength={80}
            value={step.area ?? ""}
            onChange={(e) => onChange({ ...step, area: e.target.value || null })}
          />
        </label>
      </div>
      <div className="support-pair">
        <label className="support-field">
          {t("flowHomesBedrooms")}
          <input
            className="support-input"
            type="number"
            inputMode="numeric"
            min={0}
            max={20}
            value={step.bedrooms ?? ""}
            onChange={(e) => onChange({ ...step, bedrooms: number(e.target.value, 20) })}
          />
        </label>
        <label className="support-field">
          {t("flowHomesMaxPrice", { currency })}
          <input
            className="support-input"
            type="number"
            inputMode="numeric"
            min={1}
            value={step.maxPrice ?? ""}
            onChange={(e) => onChange({ ...step, maxPrice: number(e.target.value, 1e12) || null })}
          />
        </label>
      </div>
      <p className="support-muted">{t("flowHomesNote")}</p>
    </>
  );
}
