"use client";

import { useState } from "react";
import { useTrouble } from "@/components/public/use-trouble";
import { TimeChooser } from "@/components/crm/calendar/time-chooser";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/format";
import type { ViewingChoice } from "@/lib/intake/answer";

/** Somebody who enquired chooses a viewing time, opened from the first answer. */
export function ViewingCard({ token, initial }: { token: string; initial: ViewingChoice }) {
  const t = useT("intake");
  const locale = useLocale();
  const trouble = useTrouble();
  const { timeZone } = initial;
  const [bookedAt, setBooked] = useState(initial.bookedAt);
  const [chosen, setChosen] = useState("");
  const book = useSave(
    (start: string) => request<{ startsAt: string }>("/api/viewing", { body: { token, start, lang: locale } }),
    {
      quiet: true,
      onDone: (done) => setBooked(done.startsAt),
    },
  );
  const taken = book.error instanceof RequestError && book.error.code === "time_taken" ? book.error : null;
  const times = taken ? (taken.details.times as string[]) : initial.times;
  const long = { dateStyle: "full", timeZone } as const;
  const clock = { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone } as const;
  return (
    <div className="ui-form">
      <div>
        {bookedAt ? (
          <p className="visit-when">
            {formatDate(locale, bookedAt, long)}, {formatDate(locale, bookedAt, clock)}
          </p>
        ) : null}
        <p dir="auto">{initial.home}</p>
        <p className="muted">{t("viewingWith", { agent: initial.agent, agency: initial.agency })}</p>
      </div>
      {bookedAt ? (
        <div className="ui-notice" role="status">
          {t("viewingBooked")}
        </div>
      ) : (
        <>
          {book.error ? (
            <div className="ui-notice" data-tone="danger" role="alert">
              {trouble(book.error)}
            </div>
          ) : null}
          {times.length ? (
            <form
              className="ui-form"
              onSubmit={(event) => {
                event.preventDefault();
                void book.run(chosen);
              }}
            >
              <TimeChooser times={times} timeZone={timeZone} chosen={chosen} onChoose={setChosen} />
              <button type="submit" className="shell-btn" data-variant="primary" disabled={!times.includes(chosen) || book.busy}>
                {t("viewingBook")}
              </button>
            </form>
          ) : (
            <p>{t("viewingNone")}</p>
          )}
        </>
      )}
    </div>
  );
}
