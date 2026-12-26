"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Card, StatusChip } from "@/components/invizo/support/layout";
import type { Trigger } from "@/lib/support-flows/definition";
import type { FlowCounts } from "@/lib/support-flows/counts";
import type { FlowSummary } from "@/lib/support-flows/store";
import { FlowEditor } from "./flow-editor";
import { askFirst } from "@/components/invizo/ui/confirm";

export type FlowsData = {
  flows: FlowSummary[];
  articles: { id: string; title: string }[];
  /** Keyed by the number of days. */ counts: Record<number, Record<string, FlowCounts>>;
};

const PERIODS = [7, 30, 90] as const;

type T = ReturnType<typeof useT<"supportAdmin">>;

const startsLine = (t: T, trigger: Trigger) => {
  if (trigger.type === "new") return t("flowStartsNew");
  const values = trigger.values.join(", ") || t("flowNoneYet");
  return t(trigger.type === "words" ? "flowStartsWords" : "flowStartsPages", { values });
};

function countsLine(t: T, counts: FlowCounts | undefined, days: number) {
  if (!counts?.reached) return t("flowCountsNone");
  if (!counts.started) return t("flowCountsNoneInPeriod", { days });
  const open = counts.started - counts.finished - counts.handed - counts.left;
  return t(open ? "flowCountsOpen" : "flowCounts", {
    days,
    started: counts.started,
    finished: counts.finished,
    handed: counts.handed,
    left: counts.left,
    open,
  });
}

/** The switched-on flow above this one that starts on every new conversation, so this one never gets a turn. */
const hiddenBy = (flows: FlowSummary[], index: number) =>
  flows[index].published && flows[index].enabled
    ? flows.slice(0, index).find((flow) => flow.enabled && flow.starts?.type === "new")
    : undefined;

export function FlowsTab({ websiteId, data, canEdit }: { websiteId: number; data: FlowsData; canEdit: boolean }) {
  const router = useRouter();
  const t = useT("supportAdmin");
  const [openId, setOpenId] = useState<string | null>(null);
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [told, setTold] = useState("");

  async function call(url: string, init: RequestInit) {
    setError(null);
    setBusy(true);
    const response = await fetch(url, init).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    setBusy(false);
    if (!response || !response.ok) {
      setError(body?.error ?? t("flowNoReach"));
      return null;
    }
    router.refresh();
    return body;
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const made = await call("/api/support/flows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ websiteId, name }),
    });
    if (!made) return;
    setName("");
    setOpenId(made.id);
  }

  async function move(flow: FlowSummary, to: "up" | "down", place: number) {
    setTold("");
    const done = await call(`/api/support/flows/${flow.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ websiteId, move: to }),
    });
    if (done) setTold(t("flowMoved", { name: flow.name, place, total: data.flows.length }));
  }

  const open = data.flows.find((flow) => flow.id === openId);
  if (open)
    return (
      <FlowEditor
        key={open.id}
        websiteId={websiteId}
        flow={open}
        canEdit={canEdit}
        articles={data.articles}
        stops={data.counts[days]?.[open.id]?.stops ?? {}}
        days={days}
        onClose={() => setOpenId(null)}
      />
    );

  return (
    <div className="support-tab-panel">
      {canEdit ? null : (
        <p role="note" className="support-readonly">
          {t("flowReadOnlyList")}
        </p>
      )}
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}
      <Card
        title={t("flowListTitle")}
        sub={t("flowListSub")}
        actions={
          data.flows.length ? (
            <select
              className="shell-select"
              aria-label={t("flowPeriodLabel")}
              value={days}
              onChange={(e) => setDays(Number(e.target.value) as (typeof PERIODS)[number])}
            >
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {t("flowPeriod", { days: p })}
                </option>
              ))}
            </select>
          ) : null
        }
      >
        {data.flows.length === 0 ? (
          <p className="support-muted">{t("flowEmpty")}</p>
        ) : (
          <ul className="support-rows" data-flat>
            {data.flows.map((flow, index) => (
              <li key={flow.id}>
                <span className="support-rows-main">
                  <span className="support-rows-title">
                    {flow.name}{" "}
                    <StatusChip tone={flow.published && flow.enabled ? "ok" : "off"}>
                      {t(!flow.published ? "flowStatusNotPublished" : flow.enabled ? "flowOn" : "flowOff")}
                    </StatusChip>
                    {flow.published && flow.changed ? (
                      <>
                        {" "}
                        <StatusChip tone="warn">{t("flowUnpublishedChanges")}</StatusChip>
                      </>
                    ) : null}
                  </span>
                  <span className="support-muted">{startsLine(t, flow.draft.trigger)}</span>
                  <span className="support-muted">{countsLine(t, data.counts[days]?.[flow.id], days)}</span>
                  {data.counts[days]?.[flow.id]?.started ? (
                    <span className="support-muted">
                      {t("flowResults", {
                        leads: data.counts[days][flow.id].leads,
                        viewings: data.counts[days][flow.id].viewings,
                      })}
                    </span>
                  ) : null}
                  {hiddenBy(data.flows, index) ? (
                    <span className="support-field-error">
                      {t("flowNeverStarts", { name: hiddenBy(data.flows, index)!.name })}
                    </span>
                  ) : null}
                </span>
                <span className="support-btn-row">
                  {canEdit && data.flows.length > 1 ? (
                    <>
                      <button
                        type="button"
                        className="shell-btn"
                        disabled={busy || index === 0}
                        aria-label={t("flowMoveUp", { name: flow.name })}
                        onClick={() => void move(flow, "up", index)}
                      >
                        {t("flowUp")}
                      </button>
                      <button
                        type="button"
                        className="shell-btn"
                        disabled={busy || index === data.flows.length - 1}
                        aria-label={t("flowMoveDown", { name: flow.name })}
                        onClick={() => void move(flow, "down", index + 2)}
                      >
                        {t("flowDown")}
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    className="shell-btn"
                    aria-label={t(canEdit ? "flowEditAria" : "flowViewAria", { name: flow.name })}
                    onClick={() => setOpenId(flow.id)}
                  >
                    {t(canEdit ? "flowEdit" : "flowView")}
                  </button>
                  {canEdit && flow.published ? (
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={busy}
                      aria-label={t(flow.enabled ? "flowSwitchOffAria" : "flowSwitchOnAria", { name: flow.name })}
                      onClick={() =>
                        void call(`/api/support/flows/${flow.id}`, {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ websiteId, enabled: !flow.enabled }),
                        })
                      }
                    >
                      {t(flow.enabled ? "flowSwitchOff" : "flowSwitchOn")}
                    </button>
                  ) : null}
                  {canEdit ? (
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={busy}
                      aria-label={t("flowDeleteAria", { name: flow.name })}
                      onClick={async () => {
                        if (await askFirst(t("flowDeleteConfirm", { name: flow.name }), t("flowDelete")))
                          void call(`/api/support/flows/${flow.id}?websiteId=${websiteId}`, { method: "DELETE" });
                      }}
                    >
                      {t("flowDelete")}
                    </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {data.flows.length > 1 ? <p className="support-muted">{t("flowPriorityNote")}</p> : null}
        <p role="status" className="sr-only">
          {told}
        </p>
      </Card>
      {canEdit ? (
        <Card title={t("flowNewTitle")}>
          <form className="support-btn-row" onSubmit={create}>
            <input
              className="support-input support-grow"
              aria-label={t("flowNewAria")}
              placeholder={t("flowNewPlaceholder")}
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <button type="submit" className="shell-btn" data-variant="primary" disabled={busy || !name.trim()}>
              {t("flowCreate")}
            </button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
