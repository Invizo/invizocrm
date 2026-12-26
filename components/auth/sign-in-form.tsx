"use client";

import Link from "next/link";
import { useState } from "react";
import { PasswordField } from "@/components/auth/password-field";
import { TextField } from "@/components/invizo/ui/field";
import { messageOf, RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import type { CompanyChoice } from "@/lib/auth/company/config";

/** The sign-in library answers errors as { code, message }, so they are read here instead of in lib/http/client. */
export async function authCall<T = Record<string, unknown>>(path: string, body: unknown = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new RequestError(0, "offline", "No connection. Nothing was changed.");
  }
  const data = (await response.json().catch(() => null)) as (T & { code?: string; message?: string }) | null;
  if (!response.ok)
    throw new RequestError(response.status, data?.code ?? "failed", data?.message ?? "This did not work. Try again.");
  return data as T;
}

type Answer = { twoFactorRedirect?: boolean };

/** Goes on after a right password. With a second step on, asks for the code first. */
async function goOn(answer: Answer, next: string): Promise<void> {
  if (!answer.twoFactorRedirect) return window.location.assign(next);
  let way = "email";
  try {
    await authCall("/two-factor/send-otp");
  } catch (error) {
    if (!(error instanceof RequestError) || error.code !== "USE_AUTHENTICATOR") throw error;
    way = "app";
  }
  window.location.assign(`/two-step?way=${way}&next=${encodeURIComponent(next)}`);
}

export const signIn = async (email: string, password: string, next: string): Promise<void> =>
  goOn(await authCall<Answer>("/sign-in/email", { email, password }), next);

export function SignInForm({
  next,
  canSignUp,
  companies,
  problem,
}: {
  next: string;
  canSignUp: boolean;
  companies: CompanyChoice[];
  problem: string | null;
}) {
  const t = useT("auth");
  // Set while the form asks for the name and password of a company directory instead of an email.
  const [directory, setDirectory] = useState<CompanyChoice | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(problem ?? "");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!directory) await signIn(name, password, next);
      else {
        const { workspaceId } = directory;
        await goOn(await authCall<Answer>("/sign-in/username", { workspaceId, username: name, password }), next);
      }
    } catch (thrown) {
      const wrong = thrown instanceof RequestError && thrown.status === 401;
      setError(wrong ? t(directory ? "wrongDirectory" : "wrongPassword") : messageOf(thrown));
      setBusy(false);
    }
  };
  const change = (to: CompanyChoice | null) => {
    setDirectory(to);
    setName("");
    setPassword("");
    setError("");
  };
  return (
    <>
      <form key={directory?.workspaceId ?? "email"} className="ui-form" onSubmit={submit}>
        {directory ? <h2 className="entry-part">{t("directoryTitle", { label: directory.label })}</h2> : null}
        {error ? (
          <div className="ui-notice" data-tone="danger" role="alert">
            {error}
          </div>
        ) : null}
        <TextField
          label={t(directory ? "username" : "email")}
          type={directory ? "text" : "email"}
          value={name}
          onChange={setName}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus
        />
        <PasswordField label={t("password")} value={password} onChange={setPassword} autoComplete="current-password" />
        <button type="submit" className="shell-btn" data-variant="primary" data-size="lg" disabled={busy}>
          {t("signIn")}
        </button>
        {directory ? null : (
          <div className="ui-actions" style={{ justifyContent: "space-between" }}>
            <Link className="link" href="/forgot-password">
              {t("forgot")}
            </Link>
            {canSignUp ? (
              <Link className="link" href="/sign-up">
                {t("createWorkspaceLink")}
              </Link>
            ) : null}
          </div>
        )}
      </form>
      {companies.length ? (
        <div className="entry-company">
          <p className="ui-hint">{t("orCompany")}</p>
          {companies
            .filter((company) => company !== directory)
            .map((company) =>
              company.method === "OIDC" ? (
                <a
                  key={company.workspaceId}
                  className="shell-btn"
                  data-size="lg"
                  href={`/api/auth/company/start?${new URLSearchParams({ workspace: company.workspaceId, next })}`}
                >
                  {company.label}
                </a>
              ) : (
                <button
                  key={company.workspaceId}
                  type="button"
                  className="shell-btn"
                  data-size="lg"
                  onClick={() => change(company)}
                >
                  {company.label}
                </button>
              ),
            )}
          {directory ? (
            <button type="button" className="shell-btn" data-size="lg" onClick={() => change(null)}>
              {t("useEmail")}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
