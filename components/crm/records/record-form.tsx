"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { PeopleEditor, type DealPerson } from "@/components/crm/deals/people-editor";
import { usePipelines } from "@/components/crm/deals/shared";
import { LinkPicker } from "@/components/crm/records/link-picker";
import { useColleagues, useFieldLabel, type FieldAccess } from "@/components/crm/records/shared";
import { DialogActions } from "@/components/settings/dialog-actions";
import { useWorkspace, useOffers } from "@/components/invizo/layout/workspace-context";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { applies, type FieldDef, type RecordDefinition } from "@/lib/records/definitions";
import type { Match } from "@/lib/records/duplicates";
import type { RecordView } from "@/lib/records/engine";
import { currencyChoices } from "@/lib/regions";
import { checkRecord } from "@/lib/records/values";

type Draft = Record<string, string | string[]>;

const INPUT_TYPE: Partial<Record<FieldDef["kind"], string>> = {
  email: "email",
  phone: "tel",
  money: "text",
  phones: "tel",
  day: "date",
};

const asDraft = (field: FieldDef, value: unknown): string | string[] =>
  field.kind === "multi" || field.kind === "links"
    ? ((value || []) as string[])
    : field.kind === "flag"
      ? value
        ? "true"
        : ""
      : field.kind === "day"
        ? String(value ?? "").slice(0, 10)
        : Array.isArray(value)
          ? value.join(", ")
          : String(value ?? "");

/** Short answers stand two to a row, so a property's long form stays readable. */
const HALF = new Set(["number", "decimal", "money", "currency", "select", "day", "phone", "email"]);

function Checks({
  legend,
  options,
  value,
  onChange,
  error,
}: {
  legend: string;
  options: { value: string; label: string; disabled?: boolean }[];
  value: string[];
  onChange: (value: string[]) => void;
  error?: string;
}) {
  if (!options.length) return null;
  return (
    <fieldset className="crm-checks">
      <legend className="ui-label">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="ui-check">
          <input
            type="checkbox"
            disabled={option.disabled}
            checked={value.includes(option.value)}
            onChange={(event) =>
              onChange(event.target.checked ? [...value, option.value] : value.filter((entry) => entry !== option.value))
            }
          />
          {option.label}
        </label>
      ))}
      {error ? (
        <p className="ui-error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/** The form scrolls, so a warning at its end would stay out of sight. */
export const showNotice = (node: HTMLElement | null) => node?.scrollIntoView({ block: "center" });

/** Adds a record, or changes one. The checks are the server's own, run here first. */
export function RecordForm({
  definition,
  access,
  record,
  focus,
  onClose,
  onSaved,
}: {
  definition: RecordDefinition;
  access: FieldAccess;
  record?: RecordView;
  /** The field to start at. */
  focus?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const t = useT("records");
  const p = useT("properties");
  const d = useT("deals");
  const { country, currency, userId, addressLookup } = useWorkspace();
  const labelOf = useFieldLabel();
  const offers = useOffers();
  const colleagues = useColleagues();
  const fields = definition.fields.filter(
    (field) => !field.readOnly && access.writable.includes(field.name) && (record || !field.later),
  );
  const [draft, setDraft] = useState<Draft>(() =>
    Object.fromEntries(
      fields.map((field) => [
        field.name,
        asDraft(field, record ? record.values[field.name] : field.kind === "currency" ? currency : field.initial),
      ]),
    ),
  );
  const [assignedToId, setAssigned] = useState(record ? (record.assignedToId ?? "") : userId);
  const [teamIds, setTeams] = useState<string[] | null>(record ? record.teamIds : null);
  const [collaboratorIds, setCollaborators] = useState(record?.collaboratorIds ?? []);
  const [linked, setLinked] = useState(record?.links ?? {});
  // A new deal also says where it starts and who is in it. Later both have a card of their own.
  const isNewDeal = definition.type === "deal" && !record;
  const pipelines = usePipelines(isNewDeal).data?.pipelines.filter((pipeline) => !pipeline.archived) ?? [];
  const [pipelineId, setPipeline] = useState("");
  const [parties, setParties] = useState<DealPerson[]>([]);
  const [found, setFound] = useState<Record<string, string>>({});
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [checking, setChecking] = useState(false);
  const kind = t(definition.type as "lead");
  const shown = fields.filter((field) => applies(field, draft));

  const save = useSave(
    async (body: Record<string, unknown>) => {
      if (record) {
        await request(`/api/records/${definition.slug}/${record.id}`, { method: "PATCH", body });
        return record.id;
      }
      return (await request<{ id: string }>(`/api/records/${definition.slug}`, { body })).id;
    },
    { quiet: true, done: record ? t("saved") : t("added"), onDone: onSaved },
  );

  const locate = useSave(
    () => {
      const address = ["name", "postalCode", "city"].map((name) => draft[name]).filter(Boolean);
      return request<{ latitude: number; longitude: number }>("/api/properties/position", {
        body: { address: address.join(", ") },
      });
    },
    {
      quiet: true,
      done: p("findPositionFound"),
      onDone: ({ latitude, longitude }) =>
        setDraft((now) => ({ ...now, latitude: String(latitude), longitude: String(longitude) })),
    },
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const { errors } = checkRecord(
      definition,
      Object.fromEntries(shown.map((field) => [field.name, draft[field.name]])),
      country,
      Boolean(record),
    );
    setFound(errors);
    if (Object.keys(errors).length) return;
    // Only what changed is sent, so two people editing different fields do not undo each other.
    const changed = record
      ? Object.fromEntries(
          fields
            .filter((field) => JSON.stringify(draft[field.name]) !== JSON.stringify(asDraft(field, record.values[field.name])))
            .map((field) => [field.name, draft[field.name]]),
        )
      : draft;
    const body = {
      ...changed,
      ...((assignedToId || null) !== (record?.assignedToId ?? null) && { assignedToId: assignedToId || null }),
      ...(teamIds && JSON.stringify(teamIds) !== JSON.stringify(record?.teamIds) && { teamIds }),
      ...(isNewDeal && {
        pipelineId: pipelineId || undefined,
        contacts: parties.map(({ contactId, part }) => ({ contactId, part })),
      }),
      ...(record && JSON.stringify(collaboratorIds) !== JSON.stringify(record.collaboratorIds) && { collaboratorIds }),
    };
    const reach = ["email", "emails", "phone", "phones"];
    // Asked only when an email or number is new, and once: the second click saves.
    if (
      !["lead", "contact"].includes(definition.type) ||
      matches ||
      !reach.some((name) => name in changed && changed[name]?.length)
    ) {
      void save.run(body);
      return;
    }
    setChecking(true);
    request<{ matches: Match[] }>(`/api/records/${definition.slug}/duplicates`, {
      body: { ...Object.fromEntries(reach.map((name) => [name, changed[name]])), exceptId: record?.id },
    })
      .then((result) => result.matches)
      // The warning helps but must not stand in the way of saving.
      .catch((): Match[] => [])
      .then((list) => {
        setChecking(false);
        if (list.length) setMatches(list);
        else void save.run(body);
      });
  };

  const error = (name: string) => found[name] ?? save.fields[name];
  const set = (name: string) => (value: string | string[]) => {
    setDraft((now) => ({ ...now, [name]: value }));
    if (/^(email|phone)/.test(name)) setMatches(null);
  };
  const people = colleagues.data?.people ?? [];
  const currencies = useMemo(() => currencyChoices(), []);

  const control = (field: FieldDef) => {
    const label = labelOf(field);
    const value = draft[field.name];
    if (field.kind === "flag")
      return (
        <label className="ui-check">
          <input
            type="checkbox"
            checked={value === "true"}
            onChange={(event) => set(field.name)(event.target.checked ? "true" : "")}
          />
          {label}
        </label>
      );
    if (field.kind === "link" && field.target)
      return (
        <LinkPicker
          label={label}
          slug={field.target}
          single
          optional={!field.required}
          value={linked[field.name] ?? []}
          onChange={(next) => {
            setLinked((now) => ({ ...now, [field.name]: next }));
            set(field.name)(next[0]?.id ?? "");
          }}
          error={error(field.name)}
        />
      );
    if (field.kind === "currency")
      return (
        <SelectField
          label={label}
          error={error(field.name)}
          value={value as string}
          onChange={set(field.name)}
          options={currencies}
        />
      );
    if (field.kind === "links" && field.target)
      return (
        <LinkPicker
          label={label}
          slug={field.target}
          value={linked[field.name] ?? []}
          onChange={(next) => {
            setLinked((now) => ({ ...now, [field.name]: next }));
            set(field.name)(next.map((entry) => entry.id));
          }}
        />
      );
    if (field.kind === "multi")
      return (
        <Checks
          legend={label}
          value={value as string[]}
          onChange={set(field.name)}
          error={error(field.name)}
          options={(field.options ?? []).map((option) => ({
            value: option,
            label: t(`${field.name}_${option}` as "types_buyer"),
          }))}
        />
      );
    if (field.kind === "select")
      return (
        <SelectField
          label={label}
          optional={!field.required}
          error={error(field.name)}
          value={value as string}
          onChange={set(field.name)}
          options={[
            ...(field.required && value ? [] : [{ value: "", label: t("choose") }]),
            ...(field.options ?? []).map((option) => ({
              value: option,
              label: t(`${field.name}_${option}` as "types_buyer"),
            })),
          ]}
        />
      );
    if (field.kind === "longtext")
      return (
        <Field label={label} optional error={error(field.name)}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              value={value as string}
              onChange={(event) => set(field.name)(event.target.value)}
            />
          )}
        </Field>
      );
    return (
      <TextField
        label={label}
        optional={!field.required}
        hint={
          ["emails", "phones", "words"].includes(field.kind)
            ? t("severalHint")
            : field.label === "requestName"
              ? t("requestNameHint")
              : field.label === "dealName" && !record
                ? t("dealNameHint")
                : undefined
        }
        error={error(field.name)}
        type={INPUT_TYPE[field.kind] ?? "text"}
        inputMode={field.kind === "money" ? "decimal" : field.kind === "number" ? "numeric" : undefined}
        autoComplete="off"
        value={value as string}
        onChange={set(field.name)}
      />
    );
  };

  return (
    <Modal
      title={record ? `${t("editRecord")} ${record.name}` : t(`add${kind[0].toUpperCase()}${kind.slice(1)}` as "addLead")}
      onClose={onClose}
    >
      <form className="ui-form" onSubmit={submit} noValidate>
        {isNewDeal && pipelines.length > 1 ? (
          <SelectField
            label={d("pipeline")}
            value={pipelineId || pipelines[0].id}
            onChange={setPipeline}
            options={pipelines.map((pipeline) => ({ value: pipeline.id, label: pipeline.name }))}
          />
        ) : null}
        <div className="crm-form-grid">
          {shown.map((field) => (
            <div key={field.name} data-half={HALF.has(field.kind) || undefined} data-start={field.name === focus || undefined}>
              {control(field)}
            </div>
          ))}
        </div>
        {isNewDeal ? (
          <fieldset className="crm-plain">
            <legend className="crm-heading">{d("people")}</legend>
            <PeopleEditor value={parties} onChange={setParties} />
          </fieldset>
        ) : null}
        {addressLookup && fields.some((field) => field.name === "latitude") ? (
          <div className="crm-locate">
            <button type="button" className="shell-btn" disabled={locate.busy || !draft.name} onClick={() => void locate.run()}>
              {p("findPosition")}
            </button>
            {locate.error ? (
              <p className="ui-error" role="alert">
                {locate.error.message}
              </p>
            ) : null}
          </div>
        ) : null}
        {offers("assign") ? (
          <SelectField
            label={t("assignedTo")}
            value={assignedToId}
            onChange={setAssigned}
            options={[
              { value: "", label: t("nobody") },
              ...people
                .filter((person) => person.assignable || person.id === record?.assignedToId)
                .map((person) => ({ value: person.id, label: person.name })),
            ]}
          />
        ) : null}
        {record ? (
          <>
            <Checks
              legend={t("teams")}
              value={teamIds ?? []}
              onChange={setTeams}
              options={(colleagues.data?.teams ?? []).map((team) => ({
                value: team.id,
                label: team.name,
                disabled: !team.usable,
              }))}
            />
            <Checks
              legend={t("collaborators")}
              value={collaboratorIds}
              onChange={setCollaborators}
              options={people.map((person) => ({ value: person.id, label: person.name }))}
            />
          </>
        ) : null}
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        {matches ? (
          <div role="alert" className="crm-notice" ref={showNotice}>
            <strong>{t("duplicateTitle")}</strong>
            <ul>
              {matches.map((match) => (
                <li key={match.id}>
                  {t("duplicateBody", { name: match.name, through: match.through })}{" "}
                  <Link className="link" href={`/${match.slug}/${match.id}`} onClick={onClose}>
                    {t("duplicateOpen", { name: match.name })}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy || checking} label={matches ? t("duplicateSave") : undefined} />
      </form>
    </Modal>
  );
}
