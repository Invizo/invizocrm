"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { QueryState } from "@/components/invizo/ui/query-state";
import { Check } from "@/components/settings/check";
import { PickList } from "@/components/settings/pick-list";
import { useRoles, useTeams } from "@/components/settings/queries";
import { SignInHead } from "@/components/settings/sign-in-head";
import type { LdapConfig, OidcConfig } from "@/lib/auth/company/config";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const KEY = ["company-sign-in"];
type Method = "OIDC" | "LDAP";
type Saved = {
  method: Method;
  enabled: boolean;
  label: string;
  config: Partial<OidcConfig & LdapConfig>;
  createPeople: boolean;
  roleIds: string[];
  teamMap: Record<string, string>;
  adminsOnlyPassword: boolean;
  hasSecret: boolean;
};
type Data = {
  saved: Saved | null;
  callbackAddress: string;
  signOutAddress: string;
  signInAddress: string;
  mayCreatePeople: boolean;
};

const OIDC_START: OidcConfig = { issuer: "", clientId: "", scopes: "", groupClaim: "groups", trustEmail: false };
const LDAP_START: LdapConfig = {
  url: "",
  certificate: "",
  bindDn: "",
  baseDn: "",
  filter: "",
  userAttribute: "mail",
  emailAttribute: "mail",
  nameAttribute: "cn",
  groupAttribute: "memberOf",
};

export function CompanySettings() {
  const t = useT("settings");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<Data>("/api/company-sign-in") });
  return (
    <>
      <SignInHead current="/settings/sign-in/company" />
      <QueryState query={query} what={t("companyTitle")}>
        {(data) => <CompanyForm data={data} />}
      </QueryState>
    </>
  );
}

function CompanyForm({ data }: { data: Data }) {
  const t = useT("settings");
  const c = useT("common");
  const roles = useRoles();
  const { saved } = data;
  const [method, setMethod] = useState<Method>(saved?.method ?? "OIDC");
  const [oidc, setOidc] = useState<OidcConfig>({ ...OIDC_START, ...(saved?.method === "OIDC" && saved.config) });
  const [ldap, setLdap] = useState<LdapConfig>({ ...LDAP_START, ...(saved?.method === "LDAP" && saved.config) });
  const [secret, setSecret] = useState("");
  const [rest, setRest] = useState({
    enabled: saved?.enabled ?? false,
    label: saved?.label ?? "",
    createPeople: saved?.createPeople ?? false,
    roleIds: saved?.roleIds ?? [],
    adminsOnlyPassword: saved?.adminsOnlyPassword ?? false,
  });
  const [groups, setGroups] = useState(Object.entries(saved?.teamMap ?? {}).map(([group, teamId]) => ({ group, teamId })));
  const set = (change: Partial<typeof rest>) => setRest((current) => ({ ...current, ...change }));
  const storedSecret = saved?.hasSecret === true && saved.method === method;
  const anonymous = method === "LDAP" && ldap.bindDn.trim() === "";
  const body = () => ({
    method,
    config: method === "OIDC" ? oidc : ldap,
    ...rest,
    teamMap: Object.fromEntries(groups.filter((row) => row.group.trim() && row.teamId).map((row) => [row.group, row.teamId])),
    // Left out, the stored secret stays. An anonymous directory has none.
    secret: anonymous ? "" : secret || (storedSecret ? undefined : ""),
  });
  const save = useSave(() => request("/api/company-sign-in", { method: "PUT", body: body() }), {
    done: t("companySaved"),
    refresh: [KEY],
    onDone: () => setSecret(""),
    quiet: true,
  });
  const attempt = useSave(() => request("/api/company-sign-in/test", { body: body() }), {
    done: t("companyWorks"),
    quiet: true,
  });
  const problem = save.error ?? attempt.error;
  const fields = { ...attempt.fields, ...save.fields };
  const run = (which: typeof save) => {
    save.clear();
    attempt.clear();
    void which.run();
  };
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        run(save);
      }}
    >
      <Card>
        <CardHeader>{t("companyConnection")}</CardHeader>
        <div className="ui-card-body ui-form">
          <SelectField
            label={t("companyMethod")}
            value={method}
            onChange={(next) => setMethod(next as Method)}
            options={(["OIDC", "LDAP"] as const).map((value) => ({ value, label: t(`company_${value}`) }))}
          />
          <TextField
            label={t("companyLabel")}
            hint={t("companyLabelHint")}
            placeholder={t("companyLabelExample")}
            value={rest.label}
            onChange={(label) => set({ label })}
            maxLength={60}
            required
            error={fields.label}
          />
          {method === "OIDC" ? (
            <ProviderFields value={oidc} onChange={setOidc} fields={fields} />
          ) : (
            <DirectoryFields value={ldap} onChange={setLdap} fields={fields} />
          )}
          {anonymous ? null : (
            <TextField
              label={t(method === "OIDC" ? "clientSecret" : "bindPassword")}
              hint={storedSecret ? t("secretStored") : undefined}
              type="password"
              autoComplete="off"
              value={secret}
              onChange={setSecret}
              required={!storedSecret}
              error={fields.secret}
            />
          )}
          {method === "OIDC" ? (
            <>
              <Address label={t("callbackAddress")} hint={t("callbackAddressHint")} value={data.callbackAddress} />
              <Address label={t("signOutAddress")} hint={t("signOutAddressHint")} value={data.signOutAddress} />
            </>
          ) : null}
        </div>
      </Card>
      <Card>
        <CardHeader>{t("companyPeople")}</CardHeader>
        <div className="ui-card-body ui-form">
          <Check
            label={t("createPeople")}
            hint={t(data.mayCreatePeople ? "createPeopleHint" : "createPeopleOff")}
            checked={rest.createPeople && data.mayCreatePeople}
            disabled={!data.mayCreatePeople}
            onChange={(createPeople) => set({ createPeople })}
            error={fields.createPeople}
          />
          {rest.createPeople && data.mayCreatePeople ? (
            <QueryState query={roles} what={t("roles")} lines={2}>
              {(found) => (
                <PickList
                  legend={t("newPeopleRoles")}
                  items={found.roles.filter((role) => !role.baseline)}
                  chosen={rest.roleIds}
                  onChange={(roleIds) => set({ roleIds })}
                  empty={t("rolesNone")}
                />
              )}
            </QueryState>
          ) : null}
          <TeamMap rows={groups} onChange={setGroups} />
        </div>
      </Card>
      <Card>
        <CardHeader>{t("companyUse")}</CardHeader>
        <div className="ui-card-body ui-form">
          <Check
            label={t("companyEnabled")}
            hint={t("companyEnabledHint")}
            checked={rest.enabled}
            onChange={(enabled) => set({ enabled })}
          />
          <Check
            label={t("adminsOnlyPassword")}
            hint={t("adminsOnlyPasswordHint")}
            checked={rest.adminsOnlyPassword}
            onChange={(adminsOnlyPassword) => set({ adminsOnlyPassword })}
          />
          <Address label={t("signInAddress")} hint={t("signInAddressHint")} value={data.signInAddress} />
        </div>
      </Card>
      {problem ? (
        <div className="ui-notice" data-tone="danger" role="alert">
          {problem.message}
        </div>
      ) : null}
      <div className="ui-actions">
        <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy || attempt.busy}>
          {c("save")}
        </button>
        <button
          type="button"
          className="shell-btn"
          disabled={save.busy || attempt.busy}
          onClick={(event) => event.currentTarget.form?.reportValidity() && run(attempt)}
        >
          {t("companyTry")}
        </button>
      </div>
    </form>
  );
}

function ProviderFields({
  value,
  onChange,
  fields,
}: {
  value: OidcConfig;
  onChange: (next: OidcConfig) => void;
  fields: Record<string, string>;
}) {
  const t = useT("settings");
  return (
    <>
      <TextField
        label={t("issuer")}
        hint={t("issuerHint")}
        type="url"
        value={value.issuer}
        onChange={(issuer) => onChange({ ...value, issuer })}
        required
        error={fields["config.issuer"]}
      />
      <TextField
        label={t("clientId")}
        value={value.clientId}
        onChange={(clientId) => onChange({ ...value, clientId })}
        autoComplete="off"
        required
        error={fields["config.clientId"]}
      />
      <div className="ui-form-row">
        <TextField
          label={t("scopes")}
          hint={t("scopesHint")}
          value={value.scopes}
          onChange={(scopes) => onChange({ ...value, scopes })}
          optional
          error={fields["config.scopes"]}
        />
        <TextField
          label={t("groupClaim")}
          hint={t("groupClaimHint")}
          value={value.groupClaim}
          onChange={(groupClaim) => onChange({ ...value, groupClaim })}
          optional
          error={fields["config.groupClaim"]}
        />
      </div>
      <Check
        label={t("trustEmail")}
        hint={t("trustEmailHint")}
        checked={value.trustEmail}
        onChange={(trustEmail) => onChange({ ...value, trustEmail })}
      />
    </>
  );
}

function DirectoryFields({
  value,
  onChange,
  fields,
}: {
  value: LdapConfig;
  onChange: (next: LdapConfig) => void;
  fields: Record<string, string>;
}) {
  const t = useT("settings");
  const text = (field: keyof LdapConfig, required = false, hint?: string) => (
    <TextField
      label={t(`ldap_${field}`)}
      hint={hint}
      value={value[field]}
      onChange={(next) => onChange({ ...value, [field]: next })}
      autoComplete="off"
      spellCheck={false}
      required={required}
      optional={!required}
      error={fields[`config.${field}`]}
    />
  );
  return (
    <>
      {text("url", true, t("ldapHint_url"))}
      {text("bindDn", false, t("ldapHint_bindDn"))}
      {text("baseDn", true, t("ldapHint_baseDn"))}
      {text("filter", false, t("ldapHint_filter"))}
      <div className="ui-form-row">
        {text("userAttribute", true, t("ldapHint_userAttribute"))}
        {text("emailAttribute", true)}
        {text("nameAttribute", true)}
        {text("groupAttribute", true)}
      </div>
      <Field label={t("ldap_certificate")} hint={t("ldapHint_certificate")} error={fields["config.certificate"]} optional>
        {(ids) => (
          <textarea
            {...ids}
            className="ui-input"
            rows={3}
            spellCheck={false}
            value={value.certificate}
            onChange={(event) => onChange({ ...value, certificate: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}

/** Which group of the company's system puts a person into which team. */
function TeamMap({
  rows,
  onChange,
}: {
  rows: { group: string; teamId: string }[];
  onChange: (next: { group: string; teamId: string }[]) => void;
}) {
  const t = useT("settings");
  const c = useT("common");
  const teams = useTeams();
  const change = (index: number, next: Partial<(typeof rows)[number]>) =>
    onChange(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  return (
    <fieldset className="pick-list">
      <legend className="ui-label">{t("teamMap")}</legend>
      <p className="ui-hint">{t("teamMapHint")}</p>
      <QueryState query={teams} what={t("teams")} lines={2}>
        {(data) =>
          data.teams.length === 0 ? (
            <p className="ui-hint">{t("teamsNone")}</p>
          ) : (
            <>
              {rows.map((row, index) => (
                <div key={index} className="team-map">
                  <input
                    className="ui-input"
                    aria-label={t("teamMapGroup", { number: index + 1 })}
                    placeholder={t("teamMapGroupName")}
                    value={row.group}
                    onChange={(event) => change(index, { group: event.target.value })}
                  />
                  <select
                    className="ui-input"
                    aria-label={t("teamMapTeam", { number: index + 1 })}
                    value={row.teamId}
                    onChange={(event) => change(index, { teamId: event.target.value })}
                  >
                    <option value="">{t("chooseTeam")}</option>
                    {data.teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="shell-btn" onClick={() => onChange(rows.filter((_, at) => at !== index))}>
                    {c("remove")}
                  </button>
                </div>
              ))}
              <span>
                <button type="button" className="shell-btn" onClick={() => onChange([...rows, { group: "", teamId: "" }])}>
                  {t("teamMapAdd")}
                </button>
              </span>
            </>
          )
        }
      </QueryState>
    </fieldset>
  );
}

/** An address of this installation to enter elsewhere. */
function Address({ label, hint, value }: { label: string; hint: string; value: string }) {
  return (
    <div className="ui-field">
      <span className="ui-label">{label}</span>
      <span className="copy-line">
        <code>{value}</code>
        <CopyButton value={value} />
      </span>
      <p className="ui-hint">{hint}</p>
    </div>
  );
}
