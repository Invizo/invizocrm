"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RegionFields, type Region, type RegionChoices } from "@/components/settings/region-fields";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { OWN_NAMES, UNREVIEWED_LANGUAGES, VISITOR_LANGUAGES, type Locale } from "@/lib/i18n/locales";

type Values = Region & { name: string; remindAgents: number[]; remindContacts: number[]; visitorLanguages: Locale[] };
const REMINDERS = [15, 60, 180, 1440, 2880] as const;

export function WorkspaceSettings({ initial, choices }: { initial: Values; choices: RegionChoices }) {
  const t = useT("settings");
  const a = useT("auth");
  const k = useT("calendar");
  const c = useT("common");
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const save = useSave(() => request("/api/workspace", { method: "PATCH", body: values }), {
    done: t("workspaceSaved"),
    onDone: () => router.refresh(),
  });
  const changed = JSON.stringify(values) !== JSON.stringify(initial);
  const languages = values.visitorLanguages;
  const nameOf = (lang: Locale) =>
    UNREVIEWED_LANGUAGES.includes(lang) ? t("languageUnreviewed", { language: OWN_NAMES[lang] }) : OWN_NAMES[lang];
  const unread = languages.filter((lang) => UNREVIEWED_LANGUAGES.includes(lang));
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <PageHeader title={t("workspaceTitle")} />
      <Card>
        <CardHeader>{t("workspaceDetails")}</CardHeader>
        <div className="ui-card-body ui-form">
          <TextField
            label={a("agencyName")}
            value={values.name}
            onChange={(name) => setValues({ ...values, name })}
            required
            error={save.fields.name}
          />
          <RegionFields
            value={values}
            onChange={(next) => setValues({ ...values, ...next })}
            choices={choices}
            errors={save.fields}
            currencyHint={t("currencyHint")}
          />
        </div>
      </Card>
      <Card>
        <CardHeader>{k("remindersTitle")}</CardHeader>
        <div className="ui-card-body ui-form-row">
          {(["remindAgents", "remindContacts"] as const).map((key) => (
            <fieldset key={key} className="crm-checks">
              <legend className="ui-label">{k(key)}</legend>
              {REMINDERS.map((minutes) => (
                <label key={minutes} className="ui-check">
                  <input
                    type="checkbox"
                    checked={values[key].includes(minutes)}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        [key]: event.target.checked
                          ? [...values[key], minutes]
                          : values[key].filter((entry) => entry !== minutes),
                      })
                    }
                  />
                  {k(`remind_${minutes}`)}
                </label>
              ))}
              {save.fields[key] ? (
                <p className="ui-error" role="alert">
                  {save.fields[key]}
                </p>
              ) : null}
            </fieldset>
          ))}
        </div>
      </Card>
      <Card>
        <CardHeader>{t("languagesTitle")}</CardHeader>
        <div className="ui-card-body ui-form">
          <p className="ui-hint">{t("languagesBody")}</p>
          <fieldset className="crm-checks">
            <legend className="ui-label">{t("languagesOffered")}</legend>
            {VISITOR_LANGUAGES.map((lang) => (
              <label key={lang} className="ui-check">
                <input
                  type="checkbox"
                  checked={languages.includes(lang)}
                  disabled={languages.length === 1 && languages[0] === lang}
                  onChange={(event) =>
                    setValues({
                      ...values,
                      visitorLanguages: event.target.checked ? [...languages, lang] : languages.filter((entry) => entry !== lang),
                    })
                  }
                />
                <span lang={lang}>{nameOf(lang)}</span>
              </label>
            ))}
          </fieldset>
          {unread.map((lang) => (
            <p key={lang} className="ui-hint" role="status">
              {t("languagesUnreviewed", { language: OWN_NAMES[lang] })}
            </p>
          ))}
          <SelectField
            label={t("languagesOwn")}
            hint={t("languagesOwnHint")}
            value={languages[0]}
            onChange={(own) =>
              setValues({ ...values, visitorLanguages: [own as Locale, ...languages.filter((entry) => entry !== own)] })
            }
            options={languages.map((lang) => ({ value: lang, label: nameOf(lang) }))}
          />
        </div>
      </Card>
      <div>
        <button type="submit" className="shell-btn" data-variant="primary" disabled={!changed || save.busy}>
          {c("save")}
        </button>
      </div>
    </form>
  );
}
