"use client";

import { useState } from "react";
import { Field, TextField } from "@/components/invizo/ui/field";
import { request, RequestError } from "@/lib/http/client";
import { useLocale, useT } from "@/lib/i18n/client";
import { useTrouble } from "@/components/public/use-trouble";

const EMPTY = { name: "", email: "", phone: "", message: "", website: "" };

export function EnquiryForm({ slug, agency, who }: { slug: string; agency: string; who: string }) {
  const t = useT("listing");
  const v = useT("visitor");
  const trouble = useTrouble();
  const language = useLocale();
  const [values, setValues] = useState(EMPTY);
  const [state, setState] = useState<"open" | "busy" | "sent">("open");
  const [failure, setFailure] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const set = (name: keyof typeof EMPTY) => (value: string) => setValues((now) => ({ ...now, [name]: value }));
  if (state === "sent")
    return (
      <div role="status" className="listing-sent">
        <strong>{t("sentTitle")}</strong>
        <p>{t("sentBody", { who })}</p>
      </div>
    );
  const fields = failure?.fields ?? {};
  /** The server answers in English, so each field has its own sentence here. */
  const wrong = {
    name: fields.name && v("needName"),
    email: fields.email && v(values.email ? "wrongEmail" : "needReach"),
    phone: fields.phone && v("wrongPhone"),
    message: fields.message && v("tooLong"),
  };
  return (
    <form
      className="ui-form"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        setState("busy");
        setFailure(null);
        try {
          await request(`/api/homes/${slug}/enquiry`, { body: { ...values, language } });
          setState("sent");
        } catch (error) {
          setFailure({ message: trouble(error), fields: error instanceof RequestError ? error.fields : {} });
          setState("open");
        }
      }}
    >
      <TextField label={t("name")} autoComplete="name" value={values.name} onChange={set("name")} error={wrong.name} />
      <TextField
        label={t("email")}
        type="email"
        autoComplete="email"
        hint={t("reachHint")}
        value={values.email}
        onChange={set("email")}
        error={wrong.email}
      />
      <TextField
        label={t("phone")}
        type="tel"
        autoComplete="tel"
        value={values.phone}
        onChange={set("phone")}
        error={wrong.phone}
      />
      <Field label={t("message")} optional error={wrong.message}>
        {(ids) => (
          <textarea
            {...ids}
            className="ui-input"
            rows={4}
            maxLength={3000}
            value={values.message}
            onChange={(event) => set("message")(event.target.value)}
          />
        )}
      </Field>
      {/* Only programs that fill every field find this one. */}
      <div className="sr-only" aria-hidden="true">
        <label>
          {t("trap")}
          <input
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={values.website}
            onChange={(event) => set("website")(event.target.value)}
          />
        </label>
      </div>
      {failure && !Object.keys(fields).length ? (
        <p className="ui-error" role="alert">
          {failure.message}
        </p>
      ) : null}
      <button type="submit" className="shell-btn" data-variant="primary" disabled={state === "busy"}>
        {t("send")}
      </button>
      <p className="ui-hint">{t("goesTo", { agency })}</p>
    </form>
  );
}
