"use client";

import { useState } from "react";
import { Fig, fill, Part, useWords } from "@/components/crm/results/parts";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Field, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { FEW, GOAL_MINUTES, GOAL_SHARES, shareOf, type Figures } from "@/lib/results/figures";
import type { EnquiryResults } from "@/lib/results/results";

const save = (body: object) => request("/api/results/settings", { method: "PATCH", body });
const REFRESH = [["results"]];

export function GoalSection({ data, figures }: { data: EnquiryResults; figures: Figures }) {
  const t = useT("results");
  const { lasted, day } = useWords();
  const [changing, setChanging] = useState(false);
  const { goal } = data;
  const { written, onTime, late } = figures;
  const time = lasted(goal.minutes);
  const percent = shareOf(onTime.length, written.length);
  const part = (
    <Fig
      kind="enquiry"
      list={onTime}
      title={t("goalDone", { time })}
      text={t("partOf", { part: onTime.length, whole: written.length })}
    />
  );
  const dates =
    goal.from && goal.until
      ? t("goalDates", { from: day(goal.from), to: day(goal.until) })
      : goal.from
        ? t("goalFrom", { from: day(goal.from) })
        : goal.until
          ? t("goalUntil", { to: day(goal.until) })
          : "";
  return (
    <div className="r-goal">
      <p>
        <b>{t("goal")}</b> {t("goalSay", { share: goal.share, time })} {dates}{" "}
        {written.length >= FEW
          ? fill(t, percent >= goal.share ? "goalReached" : "goalNot", { part }, { percent })
          : fill(t, "goalSoFar", { part })}{" "}
        {late.length && written.length
          ? fill(t, "goalLate", {
              late: <Fig kind="enquiry" list={late} title={t("goalLateTitle")} text={t("messages", { count: late.length })} />,
            })
          : null}
      </p>
      {data.mayChange ? (
        <button type="button" className="shell-btn" data-size="sm" onClick={() => setChanging(true)}>
          {t("goalChange")}
        </button>
      ) : null}
      {changing ? <GoalDialog data={data} onClose={() => setChanging(false)} /> : null}
    </div>
  );
}

function GoalDialog({ data, onClose }: { data: EnquiryResults; onClose: () => void }) {
  const t = useT("results");
  const { lasted } = useWords();
  const [goal, setGoal] = useState(data.goal);
  const change = useSave(() => save({ goal }), { done: t("goalSaved"), refresh: REFRESH, onDone: onClose, quiet: true });
  const select = (key: "share" | "minutes", options: readonly number[], label: string, words: (value: number) => string) => (
    <Field label={label}>
      {(ids) => (
        <select
          {...ids}
          className="shell-select"
          value={goal[key]}
          onChange={(event) => setGoal({ ...goal, [key]: Number(event.target.value) })}
        >
          {[...new Set([...options, goal[key]])]
            .sort((a, b) => a - b)
            .map((value) => (
              <option key={value} value={value}>
                {words(value)}
              </option>
            ))}
        </select>
      )}
    </Field>
  );
  const date = (key: "from" | "until", label: string) => (
    <TextField
      label={label}
      optional
      type="date"
      value={goal[key] ?? ""}
      onChange={(value) => setGoal({ ...goal, [key]: value || null })}
      error={change.fields[`goal.${key}`] ?? change.fields[key]}
    />
  );
  return (
    <Modal title={t("goalTitle")} maxWidth={440} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void change.run();
        }}
      >
        {select("share", GOAL_SHARES, t("goalShare"), (value) => `${value}%`)}
        {select("minutes", GOAL_MINUTES, t("goalMinutes"), lasted)}
        <div className="ui-form-row">
          {date("from", t("goalStart"))}
          {date("until", t("goalEnd"))}
        </div>
        <p className="ui-hint">{t("goalDatesHint")}</p>
        {change.error && !Object.keys(change.fields).length ? <p className="ui-error">{change.error.message}</p> : null}
        <DialogActions onClose={onClose} label={t("goalSave")} disabled={change.busy} />
      </form>
    </Modal>
  );
}

/** A sum the agency makes with its own figures. It never enters a counted number. */
export function WorthSection({ data, figures }: { data: EnquiryResults; figures: Figures }) {
  const t = useT("results");
  const format = useFormat();
  const [changing, setChanging] = useState(false);
  const caught = figures.byAssistant.filter((entry) => entry.closed);
  const { estimate } = data;
  return (
    <Part
      title={t("worth")}
      answer={fill(t, "worthSay", {
        caught: <Fig kind="enquiry" list={caught} title={t("botAnswered")} text={t("enquiries", { count: caught.length })} />,
      })}
    >
      <div className="r-goal">
        <p>
          {estimate
            ? t("worthSum", {
                count: caught.length,
                rate: format.number(estimate.rate),
                fee: format.money(estimate.fee),
                sum: format.money(Math.round((caught.length * estimate.rate * estimate.fee) / 100)),
              })
            : t("worthNone")}
        </p>
        {data.mayChange ? (
          <button type="button" className="shell-btn" data-size="sm" onClick={() => setChanging(true)}>
            {t(estimate ? "worthChange" : "worthSet")}
          </button>
        ) : null}
      </div>
      {changing ? <WorthDialog data={data} onClose={() => setChanging(false)} /> : null}
    </Part>
  );
}

function WorthDialog({ data, onClose }: { data: EnquiryResults; onClose: () => void }) {
  const t = useT("results");
  const { currency } = useWorkspace();
  const [fee, setFee] = useState(String(data.estimate?.fee ?? ""));
  const [rate, setRate] = useState(String(data.estimate?.rate ?? ""));
  const half = Boolean(fee.trim()) !== Boolean(rate.trim());
  const [tried, setTried] = useState(false);
  const change = useSave(() => save({ estimate: fee.trim() ? { fee: Number(fee), rate: Number(rate) } : null }), {
    done: t("worthSaved"),
    refresh: REFRESH,
    onDone: onClose,
    quiet: true,
  });
  return (
    <Modal title={t("worthTitle")} maxWidth={440} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (!half) void change.run();
        }}
      >
        <TextField
          label={`${t("worthFee")} (${currency})`}
          value={fee}
          onChange={setFee}
          inputMode="decimal"
          error={change.fields["estimate.fee"]}
        />
        <TextField
          label={t("worthRate")}
          value={rate}
          onChange={setRate}
          inputMode="decimal"
          hint={t("worthHint")}
          error={tried && half ? t("worthBoth") : change.fields["estimate.rate"]}
        />
        {change.error && !Object.keys(change.fields).length ? <p className="ui-error">{change.error.message}</p> : null}
        <DialogActions onClose={onClose} disabled={change.busy} />
      </form>
    </Modal>
  );
}
