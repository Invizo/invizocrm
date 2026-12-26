"use client";

import { useState } from "react";
import { Check } from "@/components/settings/check";
import { messageOf, request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

/** Sends the person's answer and then their browser to where the sign-in library says: back to the app. */
function useAnswer(query: string) {
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (accept: boolean, mayChange = false) => {
    setBusy(accept ? "yes" : "no");
    setError(null);
    try {
      const { url } = await request<{ url: string }>("/api/apps/agree", { body: { query, accept, mayChange } });
      window.location.assign(url);
    } catch (thrown) {
      setError(messageOf(thrown));
      setBusy(null);
    }
  };
  return { busy, error, answer };
}

const Problem = ({ error }: { error: string | null }) =>
  error ? (
    <div className="ui-notice" data-tone="danger" role="alert">
      {error}
    </div>
  ) : null;

/** The two answers on the agreement page. Changing things is a tick of its own, and it starts empty. */
export function AgreeForm({
  query,
  app,
  asksChange,
  changesNow,
}: {
  query: string;
  app: string;
  asksChange: boolean;
  /** What the person chose when they connected this app before. */
  changesNow: boolean;
}) {
  const t = useT("apps");
  const [mayChange, setMayChange] = useState(changesNow);
  const { busy, error, answer } = useAnswer(query);
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void answer(true, mayChange);
      }}
    >
      {asksChange ? (
        <Check
          label={t("mayChange")}
          hint={t("mayChangeHint")}
          checked={mayChange}
          onChange={setMayChange}
          disabled={busy !== null}
        />
      ) : (
        <p className="ui-hint">{t("readOnly")}</p>
      )}
      <p className="ui-hint">{t("never")}</p>
      <Problem error={error} />
      <div className="ui-actions">
        <button
          type="submit"
          className="shell-btn"
          data-variant="primary"
          data-size="lg"
          disabled={busy !== null}
          aria-busy={busy === "yes"}
        >
          {t("connect", { app })}
        </button>
        <button
          type="button"
          className="shell-btn"
          data-size="lg"
          disabled={busy !== null}
          aria-busy={busy === "no"}
          onClick={() => void answer(false)}
        >
          {t("refuse")}
        </button>
      </div>
      <p className="ui-hint">{t("later")}</p>
    </form>
  );
}

/** For a person who cannot connect: the way back to the app, which is told that nothing was connected. */
export function BackToApp({ query }: { query: string }) {
  const t = useT("apps");
  const { busy, error, answer } = useAnswer(query);
  return (
    <>
      <Problem error={error} />
      <div className="ui-actions">
        <button
          type="button"
          className="shell-btn"
          data-size="lg"
          disabled={busy !== null}
          aria-busy={busy === "no"}
          onClick={() => void answer(false)}
        >
          {t("backToApp")}
        </button>
      </div>
    </>
  );
}
