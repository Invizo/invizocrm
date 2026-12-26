"use client";

import { useState } from "react";
import { PasswordField } from "@/components/auth/password-field";
import { authCall, signIn } from "@/components/auth/sign-in-form";
import { TextField } from "@/components/invizo/ui/field";
import { messageOf, request, RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (thrown) {
      setError(thrown instanceof RequestError ? thrown : new RequestError(500, "failed", messageOf(thrown)));
      setBusy(false);
      return;
    }
  };
  return { busy, setBusy, error, attempt };
}

const Problem = ({ error }: { error: RequestError | null }) =>
  error && Object.keys(error.fields).length === 0 ? (
    <div className="ui-notice" data-tone="danger" role="alert">
      {error.message}
    </div>
  ) : null;

/** Asks for an email and sends a link: password reset and public sign-up. */
export function LinkForm({ kind }: { kind: "reset" | "sign-up" }) {
  const t = useT("auth");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, attempt } = useAttempt();
  if (sent) {
    return (
      <div className="ui-notice" role="status">
        {t(kind === "reset" ? "forgotSent" : "signUpSent", { email })}
      </div>
    );
  }
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void attempt(async () => {
          if (kind === "reset") await authCall("/request-password-reset", { email, redirectTo: "/reset-password" });
          else await request("/api/sign-up", { body: { email } });
          setSent(true);
        });
      }}
    >
      <Problem error={error} />
      <TextField
        label={t("email")}
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
        required
        autoFocus
        error={error?.fields.email}
      />
      <button type="submit" className="shell-btn" data-variant="primary" data-size="lg" disabled={busy}>
        {t("sendLink")}
      </button>
    </form>
  );
}

export function ResetForm({ token, hint }: { token: string; hint: string }) {
  const t = useT("auth");
  const [password, setPassword] = useState("");
  const { busy, error, attempt } = useAttempt();
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void attempt(async () => {
          await authCall("/reset-password", { token, newPassword: password });
          window.location.assign("/sign-in?reset=done");
        });
      }}
    >
      <Problem error={error} />
      <PasswordField label={t("newPassword")} hint={hint} value={password} onChange={setPassword} autoComplete="new-password" />
      <button type="submit" className="shell-btn" data-variant="primary" data-size="lg" disabled={busy}>
        {t("changePassword")}
      </button>
    </form>
  );
}

export function InvitationForm({
  token,
  email,
  hasAccount,
  hint,
}: {
  token: string;
  email: string;
  hasAccount: boolean;
  hint: string;
}) {
  const t = useT("auth");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, attempt } = useAttempt();
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void attempt(async () => {
          await request("/api/invitation/accept", { body: { token, name: hasAccount ? undefined : name, password } });
          await signIn(email, password, "/today");
        });
      }}
    >
      <p style={{ margin: 0 }}>{t(hasAccount ? "inviteHasAccount" : "inviteNew", { email })}</p>
      <Problem error={error} />
      {/* For password managers, which save the password together with this. */}
      <input type="hidden" name="username" autoComplete="username" value={email} readOnly />
      {hasAccount ? null : (
        <TextField
          label={t("yourName")}
          value={name}
          onChange={setName}
          autoComplete="name"
          required
          autoFocus
          error={error?.fields.name}
        />
      )}
      <PasswordField
        label={t("password")}
        hint={hasAccount ? undefined : hint}
        value={password}
        onChange={setPassword}
        autoComplete={hasAccount ? "current-password" : "new-password"}
        error={error?.fields.password}
      />
      <button type="submit" className="shell-btn" data-variant="primary" data-size="lg" disabled={busy}>
        {t("join")}
      </button>
    </form>
  );
}
