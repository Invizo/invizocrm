"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { QueryState } from "@/components/invizo/ui/query-state";
import { Check } from "@/components/settings/check";
import { PickList } from "@/components/settings/pick-list";
import { usePeople } from "@/components/settings/queries";
import { SignInHead } from "@/components/settings/sign-in-head";
import type { Rules } from "@/lib/auth/rules";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const KEY = ["sign-in-rules"];
type Data = { rules: Rules; address: string | null };

export function SignInSettings() {
  const t = useT("settings");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<Data>("/api/sign-in-rules") });
  return (
    <>
      <SignInHead current="/settings/sign-in" />
      <QueryState query={query} what={t("rulesTitle")}>
        {(data) => <RulesForm {...data} />}
      </QueryState>
    </>
  );
}

const lines = (text: string) =>
  text
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter(Boolean);

function RulesForm({ rules: saved, address }: Data) {
  const t = useT("settings");
  const c = useT("common");
  const people = usePeople();
  const [rules, setRules] = useState(saved);
  const [addresses, setAddresses] = useState(saved.allowedAddresses.join("\n"));
  const set = (change: Partial<Rules>) => setRules((current) => ({ ...current, ...change }));
  const save = useSave(
    () => request("/api/sign-in-rules", { method: "PUT", body: { ...rules, allowedAddresses: lines(addresses) } }),
    { done: t("rulesSaved"), refresh: [KEY] },
  );
  const badLine = Object.entries(save.fields).find(([field]) => field.startsWith("allowedAddresses."));
  const addressError =
    save.fields.allowedAddresses ??
    (badLine ? `${lines(addresses)[Number(badLine[0].split(".")[1])]}: ${badLine[1]}` : undefined);
  const hours = (field: "sessionHours" | "idleHours", label: string, hint: string) => (
    <TextField
      label={label}
      hint={hint}
      type="number"
      min={1}
      max={720}
      value={rules[field]?.toString() ?? ""}
      onChange={(value) => set({ [field]: value === "" ? null : Number(value) })}
      error={save.fields[field]}
    />
  );
  const amount = (field: "passwordLength" | "passwordLetters" | "passwordDigits", label: string, min: number, max: number) => (
    <TextField
      label={label}
      type="number"
      min={min}
      max={max}
      required
      value={String(rules[field])}
      onChange={(value) => set({ [field]: Number(value) })}
      error={save.fields[field]}
    />
  );
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <Card>
        <CardHeader>{t("twoStepTitle")}</CardHeader>
        <div className="ui-card-body ui-form">
          <Check
            label={t("requireTwoStep")}
            hint={t("requireTwoStepHint")}
            checked={rules.requireTwoStep}
            onChange={(requireTwoStep) => set({ requireTwoStep })}
          />
          <Check
            label={t("wayApp")}
            checked={rules.twoStepByApp}
            onChange={(twoStepByApp) => set({ twoStepByApp })}
            error={save.fields.twoStepByApp}
          />
          <Check
            label={t("wayEmail")}
            hint={t("wayEmailHint")}
            checked={rules.twoStepByEmail}
            onChange={(twoStepByEmail) => set({ twoStepByEmail })}
          />
        </div>
      </Card>
      <Card>
        <CardHeader>{t("passwordsTitle")}</CardHeader>
        <div className="ui-card-body ui-form">
          <div className="ui-form-row">
            {amount("passwordLength", t("passwordLength"), 10, 64)}
            {amount("passwordLetters", t("passwordLetters"), 0, 20)}
            {amount("passwordDigits", t("passwordDigits"), 0, 20)}
          </div>
          <Check
            label={t("passwordBothCases")}
            checked={rules.passwordBothCases}
            onChange={(passwordBothCases) => set({ passwordBothCases })}
          />
          <p className="ui-hint">{t("passwordsHint")}</p>
          <SelectField
            label={t("recovery")}
            hint={t("recoveryHint")}
            value={rules.recovery}
            onChange={(recovery) => set({ recovery: recovery as Rules["recovery"] })}
            options={(["EVERYONE", "NOT_ADMINS", "NOBODY"] as const).map((value) => ({ value, label: t(`recovery_${value}`) }))}
          />
        </div>
      </Card>
      <Card>
        <CardHeader>{t("sessionsRules")}</CardHeader>
        <div className="ui-card-body ui-form">
          <div className="ui-form-row">
            {hours("sessionHours", t("sessionHours"), t("sessionHoursHint"))}
            {hours("idleHours", t("idleHours"), t("idleHoursHint"))}
          </div>
          <Check
            label={t("oneSession")}
            hint={t("oneSessionHint")}
            checked={rules.oneSession}
            onChange={(oneSession) => set({ oneSession })}
          />
        </div>
      </Card>
      <Card>
        <CardHeader>{t("addressesTitle")}</CardHeader>
        <div className="ui-card-body ui-form">
          <Field
            label={t("allowedAddresses")}
            hint={`${t("allowedAddressesHint")} ${address ? t("yourAddress", { address }) : t("noAddress")}`}
            error={addressError}
            optional
          >
            {(ids) => (
              <textarea
                {...ids}
                className="ui-input"
                rows={3}
                spellCheck={false}
                value={addresses}
                onChange={(event) => setAddresses(event.target.value)}
              />
            )}
          </Field>
          {lines(addresses).length ? (
            <QueryState query={people} what={t("people")} lines={2}>
              {(data) => (
                <PickList
                  legend={t("anywhere")}
                  hint={t("anywhereHint")}
                  items={data.people.filter((person) => person.active)}
                  chosen={rules.anywhereIds}
                  onChange={(anywhereIds) => set({ anywhereIds })}
                  empty=""
                />
              )}
            </QueryState>
          ) : null}
        </div>
      </Card>
      <div>
        <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
          {c("save")}
        </button>
      </div>
    </form>
  );
}
