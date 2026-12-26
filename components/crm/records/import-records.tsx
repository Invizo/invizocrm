"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TableBox } from "@/components/invizo/ui/table-box";
import Link from "next/link";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field, SelectField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { DEFINITIONS, definitionFor, type RecordDefinition } from "@/lib/records/definitions";
import type { ImportRow } from "@/lib/records/import";

type Slug = RecordDefinition["slug"];
type Preview = {
  headers: string[];
  mapping: (string | null)[];
  sample: string[][];
  total: number;
  ready: number;
  duplicates: number;
  refused: { row: number; reason: string; cells: string[] }[];
  refusedTotal: number;
};

/** Files go as form data, which `request` does not send. */
async function send<T>(slug: Slug, body: FormData): Promise<T> {
  const response = await fetch(`/api/records/${slug}/import`, { method: "POST", body });
  const data = await response.json().catch(() => null);
  if (response.ok) return data as T;
  throw new RequestError(response.status, data?.error?.code ?? "failed", data?.error?.message ?? "");
}

export function ImportRecords({
  initial,
  kinds,
  moveIn,
}: {
  initial: Slug;
  kinds: { slug: Slug; fields: string[] }[];
  moveIn: boolean;
}) {
  const m = useT("moves");
  const t = useT("records");
  const c = useT("common");
  const client = useQueryClient();
  const [slug, setSlug] = useState(initial);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [duplicates, setDuplicates] = useState("skip");
  // Choosing another file with the same name must count as a change.
  const [round, setRound] = useState(0);

  const body = (from: File, mapping?: (string | null)[], step?: "run") => {
    const form = new FormData();
    form.set("file", from);
    if (mapping) form.set("mapping", JSON.stringify(mapping));
    if (step) form.set("step", step);
    form.set("duplicates", duplicates);
    return form;
  };
  const look = useSave(
    (input: { slug: Slug; file: File; mapping?: (string | null)[] }) =>
      send<Preview>(input.slug, body(input.file, input.mapping)),
    { quiet: true, onDone: setPreview },
  );
  const run = useSave(() => send<{ created: number; refused: number }>(slug, body(file!, preview!.mapping, "run")), {
    done: (result) => t("importDone", { count: result.created }),
    onDone: () => {
      setFile(null);
      setPreview(null);
      setRound(round + 1);
      void client.invalidateQueries({ queryKey: ["imports"] });
      void client.invalidateQueries({ queryKey: ["records", slug] });
    },
  });
  const start = (nextSlug: Slug, nextFile: File | null) => {
    setPreview(null);
    if (nextFile) void look.run({ slug: nextSlug, file: nextFile });
  };
  const fields = DEFINITIONS[slug].fields.filter((field) =>
    kinds.find((kind) => kind.slug === slug)?.fields.includes(field.name),
  );
  const count = preview ? preview.ready - (duplicates === "skip" ? preview.duplicates : 0) : 0;

  return (
    <div className="crm-page">
      <PageHeader title={t("importTitle")} subtitle={t("importBody")} />
      {moveIn ? (
        <p style={{ margin: 0 }}>
          {m("fromImport")}{" "}
          <Link className="link" href="/settings/move">
            {m("title")}
          </Link>
        </p>
      ) : null}
      <Card>
        <div className="ui-card-body ui-form-row">
          <SelectField
            label={t("importKind")}
            value={slug}
            onChange={(next) => {
              setSlug(next as Slug);
              start(next as Slug, file);
            }}
            options={kinds.map((kind) => ({ value: kind.slug, label: t(kind.slug) }))}
          />
          <Field label={t("importFile")} error={look.error?.message}>
            {(ids) => (
              <input
                key={round}
                {...ids}
                type="file"
                className="ui-input"
                accept=".csv,.txt,.tsv,.xlsx"
                onChange={(event) => {
                  const next = event.target.files?.[0] ?? null;
                  setFile(next);
                  start(slug, next);
                }}
              />
            )}
          </Field>
        </div>
        {look.busy ? (
          <p role="status" className="crm-pad">
            {c("loading")}
          </p>
        ) : null}
      </Card>

      {preview ? (
        <>
          <div>
            <h2 className="crm-heading">{t("importColumns")}</h2>
            <TableBox>
              <table className="shell-table crm-table">
                <thead>
                  <tr>
                    <th scope="col">{t("importColumn")}</th>
                    <th scope="col">{t("importExample")}</th>
                    <th scope="col">{t("importField")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.headers.map((header, index) => (
                    <tr key={index}>
                      <td data-main>
                        <strong>{header || `#${index + 1}`}</strong>
                      </td>
                      <td data-label={t("importExample")} style={{ overflowWrap: "anywhere" }}>
                        {preview.sample[0]?.[index]}
                      </td>
                      <td>
                        <select
                          className="ui-input"
                          aria-label={`${t("importField")}: ${header}`}
                          value={preview.mapping[index] ?? ""}
                          onChange={(event) => {
                            const chosen = event.target.value || null;
                            // A field holds one column, so choosing it here frees it elsewhere.
                            const mapping = preview.mapping.map((entry, other) =>
                              other === index ? chosen : entry === chosen ? null : entry,
                            );
                            setPreview({ ...preview, mapping });
                            void look.run({ slug, file: file!, mapping });
                          }}
                        >
                          <option value="">{t("importSkip")}</option>
                          {fields.map((field) => (
                            <option key={field.name} value={field.name}>
                              {t(field.label as "name")}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableBox>
          </div>
          <Card>
            <div className="ui-card-body ui-form" aria-busy={look.busy}>
              {preview.mapping.includes("name") ? (
                <div role="status">
                  <p style={{ margin: 0 }}>{t("importReady", { count: preview.ready })}</p>
                  {preview.refusedTotal ? (
                    <p style={{ margin: 0 }}>{t("importRefused", { count: preview.refusedTotal })}</p>
                  ) : null}
                  {preview.duplicates ? (
                    <p style={{ margin: 0 }}>{t("importDuplicates", { count: preview.duplicates })}</p>
                  ) : null}
                </div>
              ) : (
                <p role="alert" className="ui-error">
                  {t("importNeedsName")}
                </p>
              )}
              {preview.refused.length ? (
                <div>
                  <h3 className="ui-label">{t("importErrors")}</h3>
                  <ul className="crm-plain">
                    {preview.refused.map((entry) => (
                      <li key={entry.row}>
                        <strong>{t("importRow", { row: entry.row })}</strong>: {entry.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {preview.duplicates ? (
                <SelectField
                  label={t("importDuplicateChoice")}
                  value={duplicates}
                  onChange={setDuplicates}
                  options={[
                    { value: "skip", label: t("importDuplicateSkip") },
                    { value: "add", label: t("importDuplicateAdd") },
                  ]}
                />
              ) : null}
              <div className="ui-actions">
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="primary"
                  disabled={run.busy || look.busy || count < 1}
                  onClick={() => void run.run()}
                >
                  {t("importRun", { count })}
                </button>
              </div>
            </div>
          </Card>
        </>
      ) : null}
      <EarlierImports />
    </div>
  );
}

function EarlierImports() {
  const t = useT("records");
  const format = useFormat();
  const list = useQuery({ queryKey: ["imports"], queryFn: () => request<{ imports: ImportRow[] }>("/api/imports") });
  const [kept, setKept] = useState<{ id: string; names: string } | null>(null);
  const undo = useSave(
    (entry: ImportRow) =>
      request<{ removed: number; kept: { name: string }[] }>(`/api/imports/${entry.id}/undo`, { method: "POST" }),
    {
      refresh: [["imports"], ["records"]],
      done: (result) => t("importUndoDone", { removed: result.removed }),
      onDone: (result, entry) =>
        setKept(result.kept.length ? { id: entry.id, names: result.kept.map((record) => record.name).join(", ") } : null),
    },
  );
  if (!list.data?.imports.length) return null;
  return (
    <Card>
      <CardHeader>{t("importHistory")}</CardHeader>
      <ul className="ui-rows">
        {list.data.imports.map((entry) => (
          <li key={entry.id}>
            <span style={{ flex: 1, minWidth: 200, overflowWrap: "anywhere" }}>
              <strong>{entry.fileName}</strong>
              <span className="ui-hint" style={{ display: "block" }}>
                {t(definitionFor(entry.recordType)?.slug ?? "contacts")}, {t("importDone", { count: entry.created })},{" "}
                {format.dateTime(entry.at)}
              </span>
              {kept?.id === entry.id ? <span role="status">{t("importKept", { names: kept.names })}</span> : null}
            </span>
            {entry.refused ? (
              <a className="shell-btn" data-size="sm" href={`/api/imports/${entry.id}`} download>
                {t("importDownload")}
              </a>
            ) : null}
            {entry.undoneAt ? (
              <span className="muted">{t("importUndone")}</span>
            ) : (
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                disabled={undo.busy}
                onClick={async () => {
                  if (await askFirst(t("importUndoQuestion", { name: entry.fileName }), t("importUndo"))) void undo.run(entry);
                }}
              >
                {t("importUndo")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
