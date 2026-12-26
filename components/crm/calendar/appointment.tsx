"use client";

import { useState } from "react";
import { useTrouble } from "@/components/public/use-trouble";
import { TimeChooser } from "@/components/crm/calendar/time-chooser";
import type { Appointment } from "@/lib/calendar/appointment";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/format";

/** A contact's own appointment, opened from the email: choose another time or cancel. */
export function AppointmentCard({ token, initial }: { token: string; initial: Appointment }) {
  const t = useT("calendar");
  const locale = useLocale();
  const trouble = useTrouble();
  const { timeZone, agency } = initial;
  const [startsAt, setStart] = useState(initial.startsAt);
  const [times, setTimes] = useState(initial.times);
  const [chosen, setChosen] = useState("");
  const [asking, setAsking] = useState(false);
  const [state, setState] = useState<"open" | "moved" | "cancelled">("open");
  const day = (at: string) => formatDate(locale, at, { dateStyle: "full", timeZone });
  const change = useSave((start: string | null) => request("/api/appointment", { body: { token, start } }), {
    quiet: true,
    onDone: (_, start) => {
      if (!start) return setState("cancelled");
      setStart(start);
      setTimes(times.filter((entry) => entry !== start));
      setChosen("");
      setState("moved");
    },
  });
  // Someone else took the time meanwhile: the answer carries the ones that are left.
  const taken = change.error instanceof RequestError && change.error.code === "time_taken" ? change.error : null;
  const offered = taken ? (taken.details.times as string[]) : times;
  if (state === "cancelled")
    return (
      <div className="ui-notice" role="status">
        {t("appointmentCancelled", { agency })}
      </div>
    );
  return (
    <div className="ui-form">
      <div>
        <p className="visit-when">
          {day(startsAt)}, {formatDate(locale, startsAt, { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone })}
        </p>
        {initial.place ? <p dir="auto">{initial.place}</p> : null}
        <p className="muted">{t("appointmentWith", { names: initial.agents.join(", ") || agency, agency })}</p>
      </div>
      {state === "moved" ? (
        <div className="ui-notice" role="status">
          {t("appointmentMoved")}
        </div>
      ) : null}
      {change.error ? (
        <div className="ui-notice" data-tone="danger" role="alert">
          {trouble(change.error)}
        </div>
      ) : null}
      {offered.length ? (
        <form
          className="ui-form"
          onSubmit={(event) => {
            event.preventDefault();
            void change.run(chosen);
          }}
        >
          <h2 className="crm-heading">{t("appointmentMove")}</h2>
          <TimeChooser times={offered} timeZone={timeZone} chosen={chosen} onChoose={setChosen} />
          <button type="submit" className="shell-btn" data-variant="primary" disabled={!chosen || change.busy}>
            {t("appointmentMoveTo")}
          </button>
        </form>
      ) : (
        <p>{t("appointmentNoTimes", { agency })}</p>
      )}
      <div className="entry-company">
        {asking ? (
          <div role="group" aria-label={t("appointmentCancelQuestion")}>
            <p style={{ marginTop: 0 }}>{t("appointmentCancelQuestion")}</p>
            <div className="ui-actions">
              <button type="button" className="shell-btn" autoFocus onClick={() => setAsking(false)}>
                {t("appointmentKeep")}
              </button>
              <button
                type="button"
                className="shell-btn"
                data-variant="danger"
                disabled={change.busy}
                onClick={() => void change.run(null)}
              >
                {t("appointmentCancel")}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="shell-btn" onClick={() => setAsking(true)}>
            {t("appointmentCancel")}
          </button>
        )}
      </div>
    </div>
  );
}
