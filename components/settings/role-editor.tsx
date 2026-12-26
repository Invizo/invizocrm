"use client";

import Link from "next/link";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { ACCESS_KEYS } from "@/components/settings/queries";
import {
  atMostRead,
  LEVEL_ACTIONS,
  LEVELS,
  REACH_PERMISSIONS,
  REACHES,
  RECORD_TYPES,
  SWITCH_PERMISSIONS,
  type FieldRight,
  type Permissions,
  type RecordType,
  type RoleRules,
  type TypeRights,
} from "@/lib/access/permissions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";

/** Where a kind of record starts when it is switched on: people work with what is theirs. */
const STARTING: TypeRights = { create: true, read: "own", edit: "own", delete: "no", stream: "own" };

export function RoleEditor({ id, name: savedName, rules: saved }: { id: string | null; name: string; rules: RoleRules }) {
  const t = useT("settings");
  const c = useT("common");
  const router = useRouter();
  const [name, setName] = useState(savedName);
  const [rules, setRules] = useState(saved);
  const save = useSave(
    () => request(id ? `/api/roles/${id}` : "/api/roles", { method: id ? "PATCH" : "POST", body: { name, rules } }),
    {
      done: t("roleSaved"),
      refresh: ACCESS_KEYS,
      onDone: () => {
        router.push("/settings/roles");
        router.refresh();
      },
    },
  );
  const setRecord = (type: RecordType, next: "off" | TypeRights | undefined) => {
    const records = { ...rules.records };
    if (next === undefined) delete records[type];
    else records[type] = next === "off" ? next : atMostRead(next);
    setRules({ ...rules, records });
  };
  const setField = (type: RecordType, field: string, next: FieldRight | undefined) => {
    const known = { ...rules.fields[type] };
    if (next) known[field] = next;
    else delete known[field];
    const fields = { ...rules.fields, [type]: known };
    if (!Object.keys(known).length) delete fields[type];
    setRules({ ...rules, fields });
  };
  const setPermission = <P extends keyof Permissions>(permission: P, next: Permissions[P] | undefined) => {
    const permissions = { ...rules.permissions };
    if (next === undefined) delete permissions[permission];
    else permissions[permission] = next;
    setRules({ ...rules, permissions });
  };
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <div>
        <Link className="link" href="/settings/roles">
          {t("allRoles")}
        </Link>
        <PageHeader title={id ? savedName : t("addRole")} subtitle={t("roleBody")} />
      </div>
      <Card>
        <div className="ui-card-body">
          <TextField
            label={t("roleName")}
            value={name}
            onChange={setName}
            required
            maxLength={80}
            autoFocus={!id}
            error={save.fields.name}
          />
        </div>
      </Card>
      <TableBox>
        <table className="shell-table crm-table role-levels">
          <caption className="sr-only">{t("levelsCaption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("recordType")}</th>
              <th scope="col">{t("access")}</th>
              <th scope="col">{t("action_create")}</th>
              {LEVEL_ACTIONS.map((action) => (
                <th key={action} scope="col">
                  {t(`action_${action}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RECORD_TYPES.map((type) => (
              <LevelRow key={type} type={type} value={rules.records[type]} onChange={(next) => setRecord(type, next)} />
            ))}
          </tbody>
        </table>
      </TableBox>
      <p className="ui-hint">{t("levelsHint")}</p>
      <Card>
        <CardHeader>{t("permissionsTitle")}</CardHeader>
        <ul className="ui-rows">
          {REACH_PERMISSIONS.map((permission) => (
            <PermissionRow
              key={permission}
              id={permission}
              label={t(`permission_${permission}`)}
              hint={t(`permissionHint_${permission}`)}
              value={rules.permissions[permission] ?? ""}
              options={REACHES.map((reach) => ({ value: reach, label: t(`reach_${reach}`) }))}
              onChange={(next) => setPermission(permission, (next || undefined) as Permissions[typeof permission] | undefined)}
            />
          ))}
          {SWITCH_PERMISSIONS.map((permission) => (
            <PermissionRow
              key={permission}
              id={permission}
              label={t(`permission_${permission}`)}
              hint={t(`permissionHint_${permission}`)}
              value={rules.permissions[permission] === undefined ? "" : String(rules.permissions[permission])}
              options={[
                { value: "false", label: c("no") },
                { value: "true", label: c("yes") },
              ]}
              onChange={(next) => setPermission(permission, next ? next === "true" : undefined)}
            />
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader>{t("fieldsTitle")}</CardHeader>
        <p className="ui-hint" style={{ padding: "12px 18px" }}>
          {t("fieldsBody")}
        </p>
        {Object.values(DEFINITIONS).map((definition) => (
          <FieldRows
            key={definition.type}
            definition={definition}
            value={rules.fields[definition.type] ?? {}}
            onChange={(field, next) => setField(definition.type, field, next)}
          />
        ))}
      </Card>
      <div className="ui-actions">
        <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy || !name.trim()}>
          {c("save")}
        </button>
        <Link className="shell-btn" href="/settings/roles">
          {c("cancel")}
        </Link>
      </div>
    </form>
  );
}

function LevelRow({
  type,
  value,
  onChange,
}: {
  type: RecordType;
  value: "off" | TypeRights | undefined;
  onChange: (next: "off" | TypeRights | undefined) => void;
}) {
  const t = useT("settings");
  const c = useT("common");
  const kind = t(`record_${type}`);
  const rights = typeof value === "object" ? value : null;
  return (
    <tr>
      <th scope="row">{kind}</th>
      <td data-label={t("access")}>
        <select
          className="ui-input"
          aria-label={`${kind}: ${t("access")}`}
          value={value === undefined ? "" : value === "off" ? "off" : "on"}
          onChange={({ target }) => onChange(target.value === "" ? undefined : target.value === "off" ? "off" : STARTING)}
        >
          <option value="">{t("notSet")}</option>
          <option value="off">{t("off")}</option>
          <option value="on">{t("on")}</option>
        </select>
      </td>
      <td data-label={rights ? t("action_create") : undefined}>
        {rights ? (
          <select
            className="ui-input"
            aria-label={`${kind}: ${t("action_create")}`}
            value={String(rights.create)}
            onChange={({ target }) => onChange({ ...rights, create: target.value === "true" })}
          >
            <option value="false">{c("no")}</option>
            <option value="true">{c("yes")}</option>
          </select>
        ) : null}
      </td>
      {LEVEL_ACTIONS.map((action) => (
        <td key={action} data-label={rights ? t(`action_${action}`) : undefined}>
          {rights ? (
            <select
              className="ui-input"
              aria-label={`${kind}: ${t(`action_${action}`)}`}
              value={rights[action]}
              onChange={({ target }) => onChange({ ...rights, [action]: target.value })}
            >
              {/* Nobody can change what they cannot read, so wider levels than "read" are not offered. */}
              {LEVELS.filter((level) => action === "read" || LEVELS.indexOf(level) <= LEVELS.indexOf(rights.read)).map(
                (level) => (
                  <option key={level} value={level}>
                    {t(`level_${level}`)}
                  </option>
                ),
              )}
            </select>
          ) : null}
        </td>
      ))}
    </tr>
  );
}

const FIELD_CHOICES: Record<string, FieldRight> = {
  hidden: { read: false, edit: false },
  read: { read: true, edit: false },
  edit: { read: true, edit: true },
};
const choiceOf = (right: FieldRight | undefined) =>
  !right ? "" : right.read === false ? "hidden" : right.edit === false ? "read" : "edit";

/** Fields of one kind of record. Closed until needed, and open when the role already sets one. */
function FieldRows({
  definition,
  value,
  onChange,
}: {
  definition: RecordDefinition;
  value: Record<string, FieldRight>;
  onChange: (field: string, next: FieldRight | undefined) => void;
}) {
  const t = useT("settings");
  const r = useT("records");
  const count = Object.keys(value).length;
  return (
    <details className="crm-fold" open={count > 0 || undefined}>
      <summary>
        {t(`record_${definition.type}`)}
        {count ? <span className="muted"> {t("fieldsSet", { count })}</span> : null}
      </summary>
      <ul className="ui-rows">
        {definition.fields
          .filter((field) => field.name !== "name")
          .map((field) => {
            const id = `field-${definition.type}-${field.name}`;
            return (
              <li key={field.name}>
                <label htmlFor={id} style={{ flex: 1, minWidth: 140 }}>
                  {r(field.label as "name")}
                </label>
                <select
                  id={id}
                  className="ui-input"
                  style={{ width: 170 }}
                  value={choiceOf(value[field.name])}
                  onChange={(event) => onChange(field.name, FIELD_CHOICES[event.target.value])}
                >
                  <option value="">{t("notSet")}</option>
                  <option value="hidden">{t("field_hidden")}</option>
                  <option value="read">{t("field_read")}</option>
                  {field.readOnly ? null : <option value="edit">{t("field_edit")}</option>}
                </select>
              </li>
            );
          })}
      </ul>
    </details>
  );
}

function PermissionRow({
  id,
  label,
  hint,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (next: string) => void;
}) {
  const t = useT("settings");
  return (
    <li>
      <span style={{ flex: 1, minWidth: 200 }}>
        <label htmlFor={`permission-${id}`} style={{ fontWeight: 500 }}>
          {label}
        </label>
        <span id={`permission-${id}-hint`} className="ui-hint" style={{ display: "block" }}>
          {hint}
        </span>
      </span>
      <select
        id={`permission-${id}`}
        aria-describedby={`permission-${id}-hint`}
        className="ui-input"
        style={{ width: 170 }}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{t("notSet")}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </li>
  );
}
