"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { askFirst } from "@/components/invizo/ui/confirm";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { OutgoingRow } from "@/lib/listings/outgoing";
import {
  layoutInput,
  OUT_FIELDS,
  OUT_FORMATS,
  OUT_STATUSES,
  usualLayout,
  type Chosen,
  type OutField,
  type OutFormat,
  type OutLayout,
} from "@/lib/listings/outgoing-shape";

const KEY = ["outgoing-feeds"];
const PATH = "/api/listings/outgoing";

/** The layout alone, so an agency can hand it to another one. It holds no address and no homes. */
function saveLayout(feed: OutgoingRow) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(feed.layout, null, 2)], { type: "application/json" }));
  link.download = `${feed.name.replace(/[^\p{L}\p{N}]+/gu, "-")}-layout.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function OutgoingFeeds({ teams }: { teams: { id: string; name: string }[] }) {
  const t = useT("outgoing");
  const format = useFormat();
  const [editing, setEditing] = useState<OutgoingRow | "new" | null>(null);
  const query = useQuery({ queryKey: KEY, queryFn: () => request<{ feeds: OutgoingRow[] }>(PATH) });
  const act = useSave(
    ({ id, action }: { id: string; action: string }) => request(`${PATH}/${id}`, { method: "POST", body: { action } }),
    {
      ...{ done: t("done"), refresh: [KEY] },
    },
  );
  const end = useSave((id: string) => request(`${PATH}/${id}`, { method: "DELETE" }), { done: t("deleted"), refresh: [KEY] });
  const add = (
    <button type="button" className="shell-btn" onClick={() => setEditing("new")}>
      {t("add")}
    </button>
  );
  return (
    <section className="out-feeds">
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h2>{t("title")}</h2>
          <p>{t("body")}</p>
        </div>
        <div className="ui-actions">{query.data?.feeds.length ? add : null}</div>
      </div>
      <QueryState query={query} what={t("title")}>
        {({ feeds }) => (
          <Card>
            {feeds.length ? (
              <ul className="ui-rows">
                {feeds.map((feed) => (
                  <li key={feed.id} className="feed-row">
                    <div>
                      <strong>{feed.name}</strong>
                      <p className="muted">
                        {[
                          t(`format_${feed.layout.format}`),
                          t("homes", { count: feed.homes }),
                          feed.collectedAt ? t("collected", { date: format.dateTime(feed.collectedAt) }) : t("never"),
                        ].join(", ")}
                      </p>
                      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                        <input
                          className="ui-input"
                          readOnly
                          aria-label={t("address", { name: feed.name })}
                          value={feed.address}
                        />
                        <CopyButton value={feed.address} label={t("copy")} />
                      </div>
                    </div>
                    {feed.paused ? <StatusPill tone="warning">{t("paused")}</StatusPill> : null}
                    <RowMenu
                      label={feed.name}
                      actions={[
                        { label: t("change"), onSelect: () => setEditing(feed) },
                        {
                          label: t(feed.paused ? "resume" : "pause"),
                          onSelect: () => void act.run({ id: feed.id, action: feed.paused ? "resume" : "pause" }),
                        },
                        { label: t("saveLayout"), onSelect: () => saveLayout(feed) },
                        {
                          label: t("newAddress"),
                          onSelect: () =>
                            void askFirst(t("newAddressQuestion", { name: feed.name }), t("newAddressDo")).then(
                              (yes) => yes && act.run({ id: feed.id, action: "new_address" }),
                            ),
                        },
                        {
                          label: t("end"),
                          danger: true,
                          onSelect: () =>
                            void askFirst(t("endQuestion", { name: feed.name }), t("end")).then((yes) => yes && end.run(feed.id)),
                        },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title={t("none")} body={t("noneBody")} action={add} />
            )}
          </Card>
        )}
      </QueryState>
      {editing ? <FeedDialog feed={editing === "new" ? null : editing} teams={teams} onClose={() => setEditing(null)} /> : null}
    </section>
  );
}

function FeedDialog({
  feed,
  teams,
  onClose,
}: {
  feed: OutgoingRow | null;
  teams: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useT("outgoing");
  const [name, setName] = useState(feed?.name ?? "");
  const [layout, setLayout] = useState<OutLayout>(feed?.layout ?? usualLayout("xml"));
  const [chosen, setChosen] = useState<Chosen>(
    feed?.chosen ?? { statuses: ["ACTIVE", "UNDER_OFFER"], purposes: ["SALE", "RENT"], teamIds: [], sourced: false },
  );
  const [wrongFile, setWrongFile] = useState(false);
  const save = useSave(
    () => request(feed ? `${PATH}/${feed.id}` : PATH, { method: feed ? "PUT" : "POST", body: { name, layout, chosen } }),
    { done: t("saved"), refresh: [KEY], onDone: onClose, quiet: true },
  );
  const load = async (file: File | undefined) => {
    if (!file) return;
    const found = layoutInput.safeParse(
      await file
        .text()
        .then(JSON.parse)
        .catch(() => null),
    );
    setWrongFile(!found.success);
    if (found.success) setLayout(found.data);
  };
  const free = layout.format !== "reso";
  const words = layout.values?.status ?? {};
  return (
    <Modal title={feed ? feed.name : t("add")} maxWidth={680} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField
          label={t("name")}
          hint={t("nameHint")}
          value={name}
          onChange={setName}
          required
          autoFocus
          error={save.fields.name}
        />
        <PickList
          legend={t("statuses")}
          items={OUT_STATUSES.map((id) => ({ id, name: t(`status_${id}`) }))}
          chosen={chosen.statuses}
          onChange={(statuses) => setChosen({ ...chosen, statuses: statuses as Chosen["statuses"] })}
          empty=""
        />
        {save.fields["chosen.statuses"] ? <p className="ui-error">{save.fields["chosen.statuses"]}</p> : null}
        <PickList
          legend={t("purposes")}
          items={(["SALE", "RENT"] as const).map((id) => ({ id, name: t(`purpose_${id}`) }))}
          chosen={chosen.purposes}
          onChange={(purposes) => setChosen({ ...chosen, purposes: purposes as Chosen["purposes"] })}
          empty=""
        />
        {save.fields["chosen.purposes"] ? <p className="ui-error">{save.fields["chosen.purposes"]}</p> : null}
        {teams.length ? (
          <PickList
            legend={t("teams")}
            hint={t("teamsHint")}
            items={teams}
            chosen={chosen.teamIds}
            onChange={(teamIds) => setChosen({ ...chosen, teamIds })}
            empty=""
          />
        ) : null}
        <Check
          label={t("sourced")}
          hint={t("sourcedHint")}
          checked={chosen.sourced}
          onChange={(sourced) => setChosen({ ...chosen, sourced })}
        />
        <SelectField
          label={t("format")}
          value={layout.format}
          onChange={(value) => setLayout({ ...layout, format: value as OutFormat })}
          options={OUT_FORMATS.map((value) => ({ value, label: t(`format_${value}`) }))}
        />
        <label className="ui-label">
          {t("load")}
          <input type="file" accept="application/json,.json" onChange={(event) => void load(event.target.files?.[0])} />
        </label>
        {wrongFile ? <p className="ui-error">{t("loadWrong")}</p> : null}
        {free ? (
          <>
            {layout.format === "csv" ? null : (
              <div className="ui-form-row">
                <TextField
                  label={t("root")}
                  value={layout.root}
                  onChange={(root) => setLayout({ ...layout, root })}
                  error={save.fields["layout.root"]}
                />
                {layout.format === "xml" ? (
                  <TextField
                    label={t("item")}
                    value={layout.item}
                    onChange={(item) => setLayout({ ...layout, item })}
                    error={save.fields["layout.item"]}
                  />
                ) : null}
              </div>
            )}
            <FieldList layout={layout} onChange={setLayout} errors={save.fields} />
            <fieldset className="pick-list">
              <legend className="ui-label">{t("words")}</legend>
              <p className="ui-hint">{t("wordsHint")}</p>
              {chosen.statuses.map((status) => (
                <TextField
                  key={status}
                  label={t(`status_${status}`)}
                  value={words[status] ?? ""}
                  onChange={(word) => {
                    const { [status]: _old, ...rest } = words;
                    setLayout({
                      ...layout,
                      values: { ...layout.values, status: word ? { ...rest, [status]: word } : rest } as OutLayout["values"],
                    });
                  }}
                />
              ))}
            </fieldset>
          </>
        ) : null}
        {save.error ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function FieldList({
  layout,
  onChange,
  errors,
}: {
  layout: OutLayout;
  onChange: (layout: OutLayout) => void;
  errors: Record<string, string>;
}) {
  const t = useT("outgoing");
  const { fields } = layout;
  const change = (index: number, next: Partial<OutLayout["fields"][number]>) =>
    onChange({ ...layout, fields: fields.map((field, at) => (at === index ? { ...field, ...next } : field)) });
  return (
    <fieldset className="pick-list">
      <legend className="ui-label">{t("fields")}</legend>
      <p className="ui-hint">{t("fieldsHint")}</p>
      {fields.map((field, index) => (
        <div key={index} className="out-field">
          <input
            className="ui-input"
            aria-label={t("fieldName")}
            aria-invalid={errors[`layout.fields.${index}.name`] ? true : undefined}
            value={field.name}
            onChange={(event) => change(index, { name: event.target.value })}
          />
          <select
            className="shell-select"
            aria-label={t("fieldFrom")}
            value={field.from ?? ""}
            onChange={(event) => change(index, { from: (event.target.value || null) as OutField | null })}
          >
            <option value="">{t("fieldFixed")}</option>
            {OUT_FIELDS.map((from) => (
              <option key={from} value={from}>
                {t(`from_${from}`)}
              </option>
            ))}
          </select>
          {field.from ? null : (
            <input
              className="ui-input"
              aria-label={t("fieldAlways")}
              placeholder={t("fieldAlways")}
              value={field.always}
              onChange={(event) => change(index, { always: event.target.value })}
            />
          )}
          <button
            type="button"
            className="crm-plain"
            aria-label={t("fieldRemove", { name: field.name })}
            onClick={() => onChange({ ...layout, fields: fields.filter((_, at) => at !== index) })}
          >
            ×
          </button>
          {errors[`layout.fields.${index}.name`] ? <p className="ui-error">{errors[`layout.fields.${index}.name`]}</p> : null}
        </div>
      ))}
      {errors["layout.fields"] ? <p className="ui-error">{errors["layout.fields"]}</p> : null}
      <button
        type="button"
        className="shell-btn"
        data-size="sm"
        onClick={() =>
          onChange({ ...layout, fields: [...fields, { name: `field${fields.length + 1}`, from: null, always: "" }] })
        }
      >
        {t("fieldAdd")}
      </button>
    </fieldset>
  );
}
