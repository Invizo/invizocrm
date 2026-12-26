"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSpan } from "@/components/crm/calendar/shared";
import { VisitPreparation } from "@/components/crm/calendar/visit-preparation";
import { useNow } from "@/components/crm/use-now";
import { useColleagues } from "@/components/crm/records/shared";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field, SelectField } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import type { EventView } from "@/lib/calendar/events";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const REFRESH = [["events"], ["event"], ["timeline"], ["today"]];

/** One event in full, with what can be done about it now: change or cancel before, say how it went after. */
export function EventDialog({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (event: EventView) => void }) {
  const t = useT("calendar");
  const c = useT("common");
  const span = useSpan();
  const now = useNow();
  const colleagues = useColleagues();
  const query = useQuery({
    queryKey: ["event", id],
    queryFn: () => request<EventView & { untold: boolean }>(`/api/events/${id}`),
    retry: false,
  });
  const cancel = useSave(() => request(`/api/events/${id}/cancel`, { method: "POST" }), {
    done: t("cancelled"),
    refresh: REFRESH,
    onDone: onClose,
  });
  const answer = useSave((tell: boolean) => request(`/api/events/${id}/tell`, { body: { tell } }), {
    done: (_, tell) => t(tell ? "untoldSent" : "untoldKept"),
    refresh: REFRESH,
  });
  const event = query.data;
  if (!event) {
    const gone = query.error instanceof RequestError && query.error.status === 404;
    return (
      <Modal title={gone ? c("notFoundTitle") : t("title")} onClose={onClose}>
        {gone ? (
          <p>{c("notFoundBody")}</p>
        ) : query.isError ? (
          <LoadError message={c("loadFailed", { what: t("title") })} onRetry={() => void query.refetch()} />
        ) : (
          <p role="status">{c("loading")}</p>
        )}
      </Modal>
    );
  }
  const names = event.agentIds
    .map((agent) => colleagues.data?.people.find((person) => person.id === agent)?.name)
    .filter(Boolean);
  const started = Date.parse(event.startsAt) <= now;
  const mayWork = event.can.edit && event.status !== "CANCELLED";
  const mailed = event.contacts.map((contact) => contact.name).join(", ");
  return (
    <Modal title={event.name} onClose={onClose}>
      <dl className="crm-facts" style={{ padding: 0 }}>
        <dt>{t("when")}</dt>
        <dd>{span(event.startsAt, event.endsAt)}</dd>
        <dt>{t("where")}</dt>
        <dd>
          {event.property ? (
            <Link className="link" href={`/properties/${event.property.id}`}>
              {event.place ?? event.property.name}
            </Link>
          ) : (
            (event.place ?? <span className="muted">{t("noPlace")}</span>)
          )}
        </dd>
        {event.contacts.length ? (
          <>
            <dt>{t("with")}</dt>
            <dd>
              {event.contacts.map((contact, index) => (
                <span key={contact.id}>
                  {index ? ", " : ""}
                  <Link className="link" href={`/contacts/${contact.id}`}>
                    {contact.name}
                  </Link>
                </span>
              ))}
            </dd>
          </>
        ) : null}
        <dt>{t("who")}</dt>
        <dd>{names.join(", ")}</dd>
        {event.notes ? (
          <>
            <dt>{t("notes")}</dt>
            <dd>{event.notes}</dd>
          </>
        ) : null}
        {event.status === "DONE" && event.interest ? (
          <>
            <dt>{t("interest")}</dt>
            <dd>{t(`interest_${event.interest as 1}`)}</dd>
            {event.feedback ? (
              <>
                <dt>{t("feedback")}</dt>
                <dd>{event.feedback}</dd>
              </>
            ) : null}
          </>
        ) : null}
      </dl>
      {["chatbot", "voice_agent", "contact"].includes(event.source) ? (
        <p className="muted">{t(`source_${event.source as "chatbot"}`)}</p>
      ) : null}
      {event.status === "CANCELLED" ? <p className="ui-notice">{t("isCancelled")}</p> : null}
      {event.untold ? (
        <div className="ui-notice" role="status">
          <p>
            {mailed
              ? t(event.status === "CANCELLED" ? "untoldCancelled" : "untoldMoved", { names: mailed })
              : t(event.status === "CANCELLED" ? "untoldCancelledNoName" : "untoldMovedNoName")}
          </p>
          <div className="ui-actions">
            <button
              type="button"
              className="shell-btn"
              data-variant="primary"
              disabled={answer.busy}
              onClick={() => void answer.run(true)}
            >
              {t("untoldTell")}
            </button>
            <button type="button" className="shell-btn" disabled={answer.busy} onClick={() => void answer.run(false)}>
              {t("untoldSkip")}
            </button>
          </div>
        </div>
      ) : null}
      {event.open && event.type === "VALUATION" && event.status !== "CANCELLED" ? <VisitPreparation id={event.id} /> : null}
      {mayWork && started && event.type !== "MEETING" ? <Feedback key={event.status} event={event} onDone={onClose} /> : null}
      {mayWork && event.status === "PLANNED" ? (
        <div className="ui-actions" data-align="end">
          <button
            type="button"
            className="shell-btn"
            disabled={cancel.busy}
            onClick={async () => {
              const question = mailed && !started ? "cancelQuestionMail" : "cancelQuestion";
              if (await askFirst(t(question, { name: event.name, names: mailed }), t("cancelEvent"), "danger", t("keepEvent")))
                void cancel.run();
            }}
          >
            {t("cancelEvent")}
          </button>
          <button
            type="button"
            className="shell-btn"
            data-variant={started ? undefined : "primary"}
            onClick={() => onEdit(event)}
          >
            {c("edit")}
          </button>
        </div>
      ) : null}
    </Modal>
  );
}

function Feedback({ event, onDone }: { event: EventView; onDone: () => void }) {
  const t = useT("calendar");
  const [interest, setInterest] = useState(String(event.interest ?? 3));
  const [feedback, setFeedback] = useState(event.feedback ?? "");
  const [declined, setDeclined] = useState(false);
  const save = useSave(
    () => request(`/api/events/${event.id}/feedback`, { body: { interest: Number(interest), feedback, declined } }),
    { quiet: true, done: t("feedbackSaved"), refresh: [...REFRESH, ["matches"]], onDone },
  );
  return (
    <form
      className="ui-form cal-feedback"
      onSubmit={(submit) => {
        submit.preventDefault();
        void save.run();
      }}
    >
      <h3 className="crm-heading">{t("feedbackTitle")}</h3>
      <SelectField
        label={t("interest")}
        value={interest}
        onChange={setInterest}
        options={(["1", "2", "3", "4", "5"] as const).map((value) => ({ value, label: t(`interest_${value}`) }))}
      />
      <Field label={t("feedback")} optional={!declined} hint={t("feedbackHint")} error={save.fields.feedback}>
        {(ids) => (
          <textarea {...ids} className="ui-input" value={feedback} onChange={(change) => setFeedback(change.target.value)} />
        )}
      </Field>
      {event.property && event.contacts.length ? (
        <div>
          <label className="ui-check">
            <input type="checkbox" checked={declined} onChange={(change) => setDeclined(change.target.checked)} />
            {t("declined")}
          </label>
          <p className="ui-hint">{t("declinedHint")}</p>
        </div>
      ) : null}
      {save.error && !Object.keys(save.fields).length ? (
        <p className="ui-error" role="alert">
          {save.error.message}
        </p>
      ) : null}
      <div className="ui-actions" data-align="end">
        <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
          {t("feedbackSave")}
        </button>
      </div>
    </form>
  );
}
