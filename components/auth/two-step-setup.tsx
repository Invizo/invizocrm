"use client";

import { useState } from "react";
import { renderSVG } from "uqr";
import { PasswordField } from "@/components/auth/password-field";
import { authCall } from "@/components/auth/sign-in-form";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { TextField } from "@/components/invizo/ui/field";
import { messageOf, RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

type Method = "totp" | "otp";
/** What the agency allows. At least one is always on. */
export type TwoStepWays = { app: boolean; email: boolean };

/** Choose how codes arrive, confirm with the password, and for an app prove that it shows the right code. */
export function TwoStepSetup({
  email,
  ways,
  hasPassword,
  onDone,
}: {
  email: string;
  ways: TwoStepWays;
  hasPassword: boolean;
  onDone: () => void;
}) {
  const t = useT("auth");
  const [method, setMethod] = useState<Method>(ways.app ? "totp" : "otp");
  const [password, setPassword] = useState("");
  const [started, setStarted] = useState<{ uri: string; codes: string[] } | null>(null);
  const [saved, setSaved] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const attempt = async (work: () => Promise<void>, refused: string) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (thrown) {
      const wrong = thrown instanceof RequestError && (thrown.status === 401 || thrown.code === "INVALID_PASSWORD");
      setError(wrong ? refused : messageOf(thrown));
    }
    setBusy(false);
  };
  const start = (event: React.FormEvent) => {
    event.preventDefault();
    void attempt(async () => {
      const result = await authCall<{ totpURI?: string; backupCodes?: string[] }>("/two-factor/enable", {
        password: hasPassword ? password : undefined,
        method,
      });
      if (method === "otp") return onDone();
      setStarted({ uri: result.totpURI ?? "", codes: result.backupCodes ?? [] });
    }, t("passwordNotRight"));
  };
  const finish = (event: React.FormEvent) => {
    event.preventDefault();
    void attempt(async () => {
      await authCall("/two-factor/verify-totp", { code: code.replace(/\s/g, "") });
      onDone();
    }, t("codeWrong"));
  };
  const problem = error ? (
    <div className="ui-notice" data-tone="danger" role="alert">
      {error}
    </div>
  ) : null;

  if (!started) {
    return (
      <form className="ui-form" onSubmit={start}>
        <fieldset style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 10 }}>
          <legend className="ui-label" style={{ padding: 0, marginBottom: 8 }}>
            {t("twoStepChoose")}
          </legend>
          {(["totp", "otp"] as const)
            .filter((choice) => (choice === "totp" ? ways.app : ways.email))
            .map((choice) => (
              <label key={choice} className="ui-check">
                <input type="radio" name="method" checked={method === choice} onChange={() => setMethod(choice)} />
                <span>
                  {t(choice === "totp" ? "twoStepApp" : "twoStepEmail")}
                  <span className="ui-hint" style={{ display: "block" }}>
                    {choice === "totp" ? t("twoStepAppHint") : t("twoStepEmailHint", { email })}
                  </span>
                </span>
              </label>
            ))}
        </fieldset>
        {problem}
        {hasPassword ? (
          <PasswordField label={t("currentPassword")} value={password} onChange={setPassword} autoComplete="current-password" />
        ) : null}
        <div className="ui-actions">
          <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
            {t("turnOn")}
          </button>
        </div>
      </form>
    );
  }
  const secret = new URL(started.uri).searchParams.get("secret") ?? "";
  return (
    <form className="ui-form" onSubmit={finish}>
      <p style={{ margin: 0 }}>{t("twoStepScan")}</p>
      {/* A white frame in both themes, because cameras need dark squares on light. */}
      <div
        aria-hidden
        style={{ width: 176, padding: 8, background: "#fff", borderRadius: 8 }}
        dangerouslySetInnerHTML={{ __html: renderSVG(started.uri, { border: 1 }) }}
      />
      <div className="ui-actions">
        <span>
          {t("twoStepKey")}: <code style={{ overflowWrap: "anywhere" }}>{secret}</code>
        </span>
        <CopyButton value={secret} />
      </div>
      <div className="ui-notice" data-tone="warning">
        <p>{t("twoStepSave")}</p>
        <ul
          style={{
            margin: "10px 0",
            padding: 0,
            listStyle: "none",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
            gap: "4px 16px",
          }}
        >
          {started.codes.map((entry) => (
            <li key={entry}>
              <code>{entry}</code>
            </li>
          ))}
        </ul>
        <CopyButton value={started.codes.join("\n")} />
      </div>
      <label className="ui-check">
        <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
        {t("twoStepSaved")}
      </label>
      {problem}
      <TextField label={t("code")} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" required />
      <div className="ui-actions">
        <button type="submit" className="shell-btn" data-variant="primary" disabled={busy || !saved}>
          {t("confirm")}
        </button>
      </div>
    </form>
  );
}
