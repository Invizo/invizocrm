"use client";

import { useState } from "react";
import { authCall } from "@/components/auth/sign-in-form";
import { TextField } from "@/components/invizo/ui/field";
import { messageOf, RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

type Way = "email" | "app" | "recovery";
const PATHS: Record<Way, string> = {
  email: "/two-factor/verify-otp",
  app: "/two-factor/verify-totp",
  recovery: "/two-factor/verify-backup-code",
};
const INTRO = { email: "codeByEmail", app: "codeByApp", recovery: "codeRecovery" } as const;

export function CodeForm({ initialWay, next }: { initialWay: "email" | "app"; next: string }) {
  const t = useT("auth");
  const [way, setWay] = useState<Way>(initialWay);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "danger" | "success"; text: string } | null>(null);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (error) {
      setNote({
        tone: "danger",
        text: error instanceof RequestError && error.status === 401 ? t("codeWrong") : messageOf(error),
      });
    }
    setBusy(false);
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void attempt(async () => {
      await authCall(PATHS[way], { code: code.replace(/\s/g, "") });
      window.location.assign(next);
    });
  };
  const change = (to: Way) => {
    setWay(to);
    setCode("");
    setNote(null);
  };
  return (
    <form className="ui-form" onSubmit={submit}>
      <p style={{ margin: 0 }}>{t(INTRO[way])}</p>
      {note ? (
        <div className="ui-notice" data-tone={note.tone} role={note.tone === "danger" ? "alert" : "status"}>
          {note.text}
        </div>
      ) : null}
      <TextField
        key={way}
        label={t(way === "recovery" ? "recoveryCode" : "code")}
        value={code}
        onChange={setCode}
        inputMode={way === "recovery" ? "text" : "numeric"}
        autoComplete="one-time-code"
        required
        autoFocus
      />
      <button type="submit" className="shell-btn" data-variant="primary" data-size="lg" disabled={busy}>
        {t("confirm")}
      </button>
      <div className="ui-actions" style={{ justifyContent: "space-between" }}>
        {way === "email" ? (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() =>
              void attempt(async () => {
                await authCall("/two-factor/send-otp");
                setNote({ tone: "success", text: t("codeSent") });
              })
            }
          >
            {t("codeAgain")}
          </button>
        ) : (
          <button type="button" className="link" onClick={() => change(way === "app" ? "recovery" : "app")}>
            {t(way === "app" ? "useRecovery" : "useApp")}
          </button>
        )}
        <a className="link" href="/sign-in">
          {t("startOver")}
        </a>
      </div>
    </form>
  );
}
