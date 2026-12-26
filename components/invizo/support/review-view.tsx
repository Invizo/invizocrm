"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { ReviewCheck, ReviewItem, ReviewList, ReviewTurn, Verdict } from "@/lib/support-bot/review-data";
import { SERIOUS } from "@/lib/support-bot/review-signs";

const KEY = ["support-review"];
const VERDICTS = { right: "reviewRight", unclear: "reviewUnclear", wrong: "reviewWrong" } as const;
const REASONS: Record<string, string> = {
  no_passages: "botReasonNoPassages",
  unsupported: "botReasonUnsupported",
  low_confidence: "botReasonLowConfidence",
  needs_person: "botReasonNeedsPerson",
  model_error: "botReasonModelError",
  unsafe: "botReasonUnsafe",
  person_request: "botReasonPersonRequest",
  privacy: "botReasonPrivacy",
  sensitive_topic: "botReasonSensitiveTopic",
  negative_sentiment: "botReasonNegativeSentiment",
  conversation: "botReasonConversation",
};

export function ReviewView() {
  const t = useT("supportAdmin");
  const [tab, setTab] = useState<"waiting" | "judged">("waiting");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<ReviewList>("/api/support/review") });
  const pick = useSave(() => request<{ picked: number }>("/api/support/review", { body: { action: "pick" } }), {
    done: ({ picked }) => t("reviewPicked", { count: picked }),
    refresh: [KEY],
  });
  return (
    <>
      <PageHeader
        title={t("reviewTitle")}
        subtitle={t("reviewBody")}
        actions={
          <button type="button" className="shell-btn" disabled={pick.busy} onClick={() => void pick.run()}>
            {t("reviewPick")}
          </button>
        }
      />
      <QueryState query={query} what={t("reviewTitle")}>
        {(data) => {
          const items = data[tab];
          return (
            <div className="review">
              <Choice random={data.random} pickedAt={data.pickedAt} />
              <div className="shell-segment" role="group" aria-label={t("reviewTitle")}>
                {(["waiting", "judged"] as const).map((name) => (
                  <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>
                    {t(name === "waiting" ? "reviewWaiting" : "reviewJudged")} <span className="num">{data[name].length}</span>
                  </button>
                ))}
              </div>
              {items.length ? (
                items.map((item) => <Item key={`${item.id}:${item.verdict}`} item={item} canWrite={data.canWrite} />)
              ) : (
                <EmptyState
                  title={t(tab === "waiting" ? "reviewEmpty" : "reviewJudgedEmpty")}
                  body={t(tab === "waiting" ? "reviewEmptyBody" : "reviewJudgedEmptyBody")}
                />
              )}
            </div>
          );
        }}
      </QueryState>
    </>
  );
}

function Choice({ random, pickedAt }: { random: number; pickedAt: string | null }) {
  const t = useT("supportAdmin");
  const format = useFormat();
  const [value, setValue] = useState(String(random));
  const save = useSave(() => request("/api/support/review", { body: { action: "random", random: Number(value) } }), {
    done: t("reviewRandomSaved"),
    refresh: [KEY],
  });
  const valid = /^\d{1,2}$/.test(value) && Number(value) <= 50;
  return (
    <form
      className="review-choice"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void save.run();
      }}
    >
      <TextField
        label={t("reviewRandom")}
        hint={t("reviewRandomHint")}
        value={value}
        onChange={setValue}
        type="number"
        min={0}
        max={50}
        inputMode="numeric"
      />
      {value !== String(random) && (
        <button type="submit" className="shell-btn" disabled={!valid || save.busy}>
          {t("reviewSave")}
        </button>
      )}
      <p className="support-muted">{pickedAt ? t("reviewLast", { time: format.dateTime(pickedAt) }) : t("reviewNever")}</p>
    </form>
  );
}

function Item({ item, canWrite }: { item: ReviewItem; canWrite: boolean }) {
  const t = useT("supportAdmin");
  const [judging, setJudging] = useState(item.verdict === null);
  const conversation = `/support/inbox?ticket=${item.ticketId}`;
  return (
    <article className="support-card" aria-labelledby={`review-${item.id}`}>
      <div className="support-card-head">
        <h2 id={`review-${item.id}`}>
          {item.who} <span className="support-muted num">#{item.number}</span>
        </h2>
        <Link href={conversation} className="shell-btn" data-size="sm">
          {t(item.verdict === "wrong" ? "reviewContact" : "reviewOpen")}
        </Link>
      </div>
      <div className="review-signs">
        {item.serious && <StatusPill tone="danger">{t(`reviewSerious_${item.serious}` as "reviewSerious_value")}</StatusPill>}
        {item.signs.map((sign) => (
          <StatusPill key={sign} tone="warning">
            {t(`reviewSign_${sign}` as "reviewSign_stopped")}
          </StatusPill>
        ))}
        {!item.serious && !item.signs.length && <StatusPill tone="neutral">{t("reviewSign_random")}</StatusPill>}
        <span className="support-muted">{item.website}</span>
      </div>
      <ol className="review-turns">
        {item.turns.map((turn) => (
          <Turn key={turn.id} turn={turn} wrong={item.verdict === "wrong" && item.turnId === turn.id} />
        ))}
      </ol>
      {item.check && <Kept item={item} check={item.check} canWrite={canWrite} />}
      {judging ? (
        <Judge item={item} onCancel={item.verdict ? () => setJudging(false) : undefined} />
      ) : (
        <div className="support-btn-row">
          <p>
            {t("reviewBy", { name: item.reviewedBy ?? "", verdict: t(VERDICTS[item.verdict!]) })}
            {item.note ? `. ${item.note}` : ""}
          </p>
          <button type="button" className="shell-btn" data-size="sm" data-variant="ghost" onClick={() => setJudging(true)}>
            {t("reviewChange")}
          </button>
        </div>
      )}
    </article>
  );
}

function Turn({ turn, wrong }: { turn: ReviewTurn; wrong: boolean }) {
  const t = useT("supportAdmin");
  const reason = turn.reason && REASONS[turn.reason];
  return (
    <li>
      <p className="review-question">{turn.question}</p>
      <p>{turn.answer ?? (reason ? t(reason as "botReasonUnsafe") : t("reviewNoAnswer"))}</p>
      {turn.answer && (
        <p className="support-muted">
          {turn.sources.length ? `${t("reviewSources")} ` : t("reviewNoSource")}
          {turn.sources.map(({ heading, href }, at) => (
            <span key={`${heading}:${at}`}>
              {at > 0 && ", "}
              {href ? <Link href={href}>{heading || t("reviewHome")}</Link> : heading}
            </span>
          ))}
        </p>
      )}
      {wrong && <StatusPill tone="danger">{t("reviewWrong")}</StatusPill>}
    </li>
  );
}

function Judge({ item, onCancel }: { item: ReviewItem; onCancel?: () => void }) {
  const t = useT("supportAdmin");
  const [verdict, setVerdict] = useState<Verdict | null>(item.verdict);
  const last = item.turns.filter((turn) => turn.answer).at(-1) ?? item.turns.at(-1);
  const [turnId, setTurnId] = useState(item.turnId ?? last?.id ?? "");
  const [serious, setSerious] = useState(item.serious ?? "");
  const [note, setNote] = useState(item.note ?? "");
  const save = useSave(
    () =>
      request(`/api/support/review/${item.id}`, {
        body: { verdict, note, ...(verdict === "wrong" && { turnId: turnId || null, serious: serious || null }) },
      }),
    { done: t(verdict === "wrong" ? "reviewWrongSaved" : "reviewSaved"), refresh: [KEY], onDone: onCancel },
  );
  return (
    <form
      className="review-judge"
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <div className="shell-segment" role="group" aria-label={t("reviewVerdict")}>
        {(Object.keys(VERDICTS) as Verdict[]).map((name) => (
          <button key={name} type="button" aria-pressed={verdict === name} onClick={() => setVerdict(name)}>
            {t(VERDICTS[name])}
          </button>
        ))}
      </div>
      {verdict === "wrong" && (
        <>
          <SelectField
            label={t("reviewWhich")}
            value={turnId}
            onChange={setTurnId}
            options={item.turns.map((turn) => ({ value: turn.id, label: turn.question.slice(0, 90) }))}
          />
          <SelectField
            label={t("reviewSeriousAsk")}
            hint={t("reviewSeriousHint")}
            value={serious}
            disabled={item.serious !== null}
            onChange={setSerious}
            options={[
              { value: "", label: t("reviewSeriousNo") },
              ...SERIOUS.map((kind) => ({ value: kind, label: t(`reviewSerious_${kind}`) })),
            ]}
          />
        </>
      )}
      {verdict && (
        <>
          <TextField label={t("reviewNote")} optional value={note} onChange={setNote} maxLength={2000} />
          <div className="support-btn-row">
            <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
              {t("reviewSave")}
            </button>
            {onCancel && (
              <button type="button" className="shell-btn" data-variant="ghost" onClick={onCancel}>
                {t("reviewCancel")}
              </button>
            )}
          </div>
        </>
      )}
    </form>
  );
}

function Kept({ item, check, canWrite }: { item: ReviewItem; check: ReviewCheck; canWrite: boolean }) {
  const t = useT("supportAdmin");
  const format = useFormat();
  const router = useRouter();
  const act = useSave(
    (action: "ask" | "settle" | "reopen") => request(`/api/support/review/checks/${check.id}`, { body: { action } }),
    { done: (_, action) => t(action === "ask" ? "reviewAsked" : "reviewSaved"), refresh: [KEY] },
  );
  const draft = useSave(() => request<{ href: string }>(`/api/support/review/${item.id}/draft`, { method: "POST" }), {
    onDone: ({ href }) => router.push(href),
  });
  const source = item.turns.find((turn) => turn.id === item.turnId)?.sources.find(({ href }) => href)?.href;
  const answer = check.answer ?? (check.reason && REASONS[check.reason] ? t(REASONS[check.reason] as "botReasonUnsafe") : null);
  return (
    <section className="review-kept" aria-label={t("reviewKept")}>
      <h3>{t("reviewKept")}</h3>
      <p className="review-question">{check.question}</p>
      <dl>
        <dt>{t("reviewBefore")}</dt>
        <dd>{check.before ?? t("reviewNoAnswer")}</dd>
        <dt>{t("reviewNow")}</dt>
        <dd>{check.askedAt ? (answer ?? t("reviewNoAnswer")) : t("reviewNotAsked")}</dd>
      </dl>
      {check.askedAt && <p className="support-muted">{t("reviewAskedAt", { time: format.dateTime(check.askedAt) })}</p>}
      <div className="support-btn-row">
        {check.settled ? (
          <>
            <StatusPill tone="success">{t("reviewSettled")}</StatusPill>
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              data-variant="ghost"
              disabled={act.busy}
              onClick={() => void act.run("reopen")}
            >
              {t("reviewReopen")}
            </button>
          </>
        ) : (
          <>
            {source && (
              <Link href={source} className="shell-btn" data-size="sm">
                {t("reviewFix")}
              </Link>
            )}
            {canWrite && (
              <button type="button" className="shell-btn" data-size="sm" disabled={draft.busy} onClick={() => void draft.run()}>
                {t("reviewDraft")}
              </button>
            )}
            <button type="button" className="shell-btn" data-size="sm" disabled={act.busy} onClick={() => void act.run("ask")}>
              {t("reviewAsk")}
            </button>
            {check.askedAt && (
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                disabled={act.busy}
                onClick={() => void act.run("settle")}
              >
                {t("reviewSettle")}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
