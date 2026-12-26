"use client";

import { useEffect, useState } from "react";
import { PasswordField } from "@/components/auth/password-field";
import { signIn } from "@/components/auth/sign-in-form";
import { RegionFields, type Region, type RegionChoices } from "@/components/settings/region-fields";
import { TextField } from "@/components/invizo/ui/field";
import { messageOf, request, RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import { usualIn } from "@/lib/regions";

export function SetupForm({ token, fixedEmail, choices }: { token: string; fixedEmail: string | null; choices: RegionChoices }) {
  const t = useT("auth");
  const [person, setPerson] = useState({ name: "", email: fixedEmail ?? "", password: "" });
  const [agency, setAgency] = useState("");
  const [region, setRegion] = useState<Region>({ country: "US", timeZone: "UTC", ...usualIn("US") });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);

  // The browser knows where the person is better than any fixed default.
  useEffect(() => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const country = new Intl.Locale(navigator.language).region;
    queueMicrotask(() =>
      setRegion((current) => ({
        ...current,
        timeZone: choices.timeZones.some((choice) => choice.value === timeZone) ? timeZone : current.timeZone,
        ...(country && choices.countries.some((choice) => choice.value === country) && { country, ...usualIn(country) }),
      })),
    );
  }, [choices]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { email } = await request<{ email: string }>("/api/setup", {
        body: { token, ...person, workspace: { name: agency, ...region } },
      });
      await signIn(email, person.password, "/today");
    } catch (thrown) {
      setError(thrown instanceof RequestError ? thrown : new RequestError(500, "failed", messageOf(thrown)));
      setBusy(false);
    }
  };
  const fields = error?.fields ?? {};
  return (
    <form className="ui-form" onSubmit={submit}>
      {error && Object.keys(fields).length === 0 ? (
        <div className="ui-notice" data-tone="danger" role="alert">
          {error.message}
        </div>
      ) : null}
      <TextField
        label={t("agencyName")}
        value={agency}
        onChange={setAgency}
        autoComplete="organization"
        required
        autoFocus
        error={fields["workspace.name"]}
      />
      <TextField
        label={t("yourName")}
        value={person.name}
        onChange={(name) => setPerson({ ...person, name })}
        autoComplete="name"
        required
        error={fields.name}
      />
      <TextField
        label={t("email")}
        type="email"
        value={person.email}
        onChange={(email) => setPerson({ ...person, email })}
        autoComplete="username"
        required
        readOnly={fixedEmail !== null}
        error={fields.email}
      />
      <PasswordField
        label={t("password")}
        hint={t("passwordHint")}
        value={person.password}
        onChange={(password) => setPerson({ ...person, password })}
        autoComplete="new-password"
        error={fields.password}
      />
      <RegionFields value={region} onChange={(next) => setRegion({ ...region, ...next })} choices={choices} />
      <button type="submit" className="shell-btn" data-variant="primary" data-size="lg" disabled={busy}>
        {t("createWorkspace")}
      </button>
    </form>
  );
}
