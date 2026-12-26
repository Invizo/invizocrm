"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useNow } from "@/components/crm/use-now";
import { EspoCrm } from "@/components/settings/espocrm";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { EXTRA, MANY, MOVE_KINDS, type MoveKind } from "@/lib/moves/fields";
import type { MoveFileView, MoveView, MovesView } from "@/lib/moves/moves";
import type { MoveReport } from "@/lib/moves/plan";
import { definitionOfKind } from "@/lib/moves/fields";

const KEY = ["moves"];
const SHOWN = 20;
const PATHS: Record<string, string> = {
  contact: "contacts",
  lead: "leads",
  company: "companies",
  property: "properties",
  deal: "deals",
};

/** What a field is called, whether it belongs to the record or only to a move. */
function useFieldName() {
  const t = useT("moves");
  const r = useT("records");
  return (kind: MoveKind, field: string) => {
    const own = definitionOfKind(kind)?.fields.find((entry) => entry.name === field);
    return own && !EXTRA[kind].includes(field) ? r(own.label as "name") : t(field as "keep");
  };
}

export function MoveIn() {
  const t = useT("moves");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<MovesView>("/api/moves") });
  const start = useSave(() => request("/api/moves", { method: "POST" }), { refresh: [KEY] });
  return (
    <div className="crm-page">
      <PageHeader title={t("title")} subtitle={t("body")} />
      <QueryState query={query} what={t("title")}>
        {(view) => (
          <>
            {view.draft ? (
              <Draft key={view.draft.id} move={view.draft} view={view} />
            ) : (
              <Card>
                <EmptyState
                  title={view.past.length ? t("title") : t("startTitle")}
                  body={t("startBody")}
                  action={
                    <button
                      type="button"
                      className="shell-btn"
                      data-variant="primary"
                      disabled={start.busy}
                      onClick={() => void start.run()}
                    >
                      {t("start")}
                    </button>
                  }
                />
              </Card>
            )}
            {view.draft ? null : <EspoCrm />}
            {view.draft || view.matchings.length ? <Matchings list={view.matchings} /> : null}
            {view.past.length ? <Past moves={view.past} /> : null}
          </>
        )}
      </QueryState>
    </div>
  );
}

/** Files go as form data, which `request` does not send. */
async function upload(id: string, file: File): Promise<void> {
  const body = new FormData();
  body.set("file", file);
  const response = await fetch(`/api/moves/${id}/files`, { method: "POST", body });
  if (response.ok) return;
  const data = await response.json().catch(() => null);
  throw new RequestError(response.status, data?.error?.code ?? "failed", data?.error?.message ?? "");
}

function Draft({ move, view }: { move: MoveView; view: MovesView }) {
  const t = useT("moves");
  const client = useQueryClient();
  const [report, setReport] = useState<MoveReport | null>(null);
  const [round, setRound] = useState(0);
  const path = `/api/moves/${move.id}`;
  // Whatever changes the files or choices makes the last trial out of date.
  const stale = { refresh: [KEY], onDone: () => setReport(null) };
  const add = useSave(
    async (files: File[]) => {
      try {
        for (const file of files) await upload(move.id, file);
      } finally {
        setRound((count) => count + 1);
        setReport(null);
        await client.invalidateQueries({ queryKey: KEY });
      }
    },
    { done: t("added"), quiet: true },
  );
  const change = useSave((body: object) => request(path, { method: "PATCH", body }), stale);
  const drop = useSave(() => request(path, { method: "DELETE" }), { refresh: [KEY] });
  const trial = useSave(() => request<MoveReport>(`${path}/trial`, { method: "POST" }), { onDone: setReport });
  // Choices that belong to the result are saved and tried at once.
  const choose = async (body: object) => {
    await change.run(body);
    await trial.run();
  };
  const run = useSave(() => request<MoveReport>(`${path}/run`, { method: "POST" }), {
    done: (result) => t("done", { count: result.kinds.reduce((sum, kind) => sum + kind.create, 0) }),
    refresh: [KEY, ["records"]],
  });
  const busy = add.busy || change.busy || trial.busy || run.busy || drop.busy;
  const count = report?.kinds.reduce((sum, kind) => sum + kind.create, 0) ?? 0;
  const something = count > 0 || Boolean(report && (report.optOuts || report.consents));
  const blocked = Boolean(report?.missingTotal) && !move.withoutLinks;
  return (
    <>
      <Card>
        <CardHeader
          actions={
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              disabled={busy}
              onClick={async () => (await askFirst(t("dropAsk"), t("drop"))) && void drop.run()}
            >
              {t("drop")}
            </button>
          }
        >
          {t("files")}
        </CardHeader>
        <div className="ui-card-body">
          <Field label={t("addFile")} hint={t("filesHint")} error={add.error?.message}>
            {(ids) => (
              <input
                key={round}
                {...ids}
                type="file"
                multiple
                disabled={busy}
                className="ui-input"
                accept=".csv,.txt,.tsv,.xlsx"
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  if (files.length) void add.run(files);
                }}
              />
            )}
          </Field>
          {add.busy ? <p role="status">{t("adding")}</p> : null}
        </div>
      </Card>
      {move.files.map((file) => (
        <FileCard key={file.id} file={file} path={`${path}/files/${file.id}`} view={view} done={() => setReport(null)} />
      ))}
      {move.files.length ? (
        <Card>
          <CardHeader>{t("trial")}</CardHeader>
          <div className="ui-card-body ui-form">
            <div style={{ maxWidth: 420 }}>
              <SelectField
                label={t("known")}
                value={move.skipKnown ? "link" : "add"}
                onChange={(value) => void change.run({ skipKnown: value === "link" })}
                options={[
                  { value: "link", label: t("knownLink") },
                  { value: "add", label: t("knownAdd") },
                ]}
              />
            </div>
            {report ? null : <p className="muted">{t("trialHint")}</p>}
            {trial.busy ? <p role="status">{t("trying")}</p> : null}
            {run.busy ? <p role="status">{t("bringing")}</p> : null}
            {report && !trial.busy ? (
              <Report
                report={report}
                view={view}
                stages={move.stages}
                busy={busy}
                onStages={(stages) => void choose({ stages })}
              />
            ) : null}
            {report?.missingTotal ? (
              <label className="ui-check">
                <input
                  type="checkbox"
                  checked={move.withoutLinks}
                  disabled={busy}
                  onChange={(event) => void choose({ withoutLinks: event.target.checked })}
                />
                <span>
                  {t("without")}
                  <span className="ui-hint" style={{ display: "block" }}>
                    {t("decide")}
                  </span>
                </span>
              </label>
            ) : null}
            <div className="ui-actions">
              {report && something ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="primary"
                  disabled={busy || blocked}
                  onClick={async () => (await askFirst(t("bringAsk", { count }), t("bring"), "plain")) && void run.run()}
                >
                  {t("bring")}
                </button>
              ) : null}
              <button
                type="button"
                className="shell-btn"
                data-variant={report ? undefined : "primary"}
                disabled={busy}
                onClick={() => void trial.run()}
              >
                {report ? t("tryAgain") : t("tryNow")}
              </button>
            </div>
          </div>
        </Card>
      ) : null}
    </>
  );
}

function FileCard({ file, path, view, done }: { file: MoveFileView; path: string; view: MovesView; done: () => void }) {
  const t = useT("moves");
  const nameOf = useFieldName();
  const [saving, setSaving] = useState<string | null>(null);
  const change = useSave((body: object) => request(path, { method: "PATCH", body }), { refresh: [KEY], onDone: done });
  const remove = useSave(() => request(path, { method: "DELETE" }), { refresh: [KEY], onDone: done });
  const save = useSave(
    (name: string) => {
      const columns = Object.fromEntries(file.columns.map(({ heading, field }) => [heading, field]));
      return request("/api/moves/matchings", { body: { name, kind: file.kind, columns } });
    },
    { done: t("matchingSaved"), refresh: [KEY], onDone: () => setSaving(null) },
  );
  const saved = view.matchings.filter((entry) => entry.kind === file.kind);
  const left = file.columns.filter((column) => !column.field).length;
  const busy = change.busy || remove.busy;
  const match = (index: number, field: string | null) =>
    void change.run({
      matching: file.columns.map((column, other) =>
        // Most fields hold one column, so choosing one here frees it elsewhere.
        other === index ? field : field && !MANY.has(field) && column.field === field ? null : column.field,
      ),
    });
  return (
    <Card>
      <CardHeader
        actions={
          <button type="button" className="shell-btn" data-size="sm" disabled={busy} onClick={() => void remove.run()}>
            {t("removeFile")}
          </button>
        }
      >
        {file.fileName}
      </CardHeader>
      <div className="ui-card-body ui-form">
        <p className="muted" style={{ margin: 0 }}>
          {t(file.product)}, {t("rows", { count: file.total })}
        </p>
        <div className="ui-form-row">
          <SelectField
            label={t("holds")}
            value={file.kind}
            onChange={(kind) => void change.run({ kind })}
            options={MOVE_KINDS.map((kind) => ({ value: kind, label: t(kind) }))}
          />
          {saved.length ? (
            <SelectField
              label={t("useMatching")}
              value=""
              onChange={(matchingId) => matchingId && void change.run({ matchingId })}
              options={[{ value: "", label: t("choose") }, ...saved.map((entry) => ({ value: entry.id, label: entry.name }))]}
            />
          ) : null}
        </div>
        {left ? <p style={{ margin: 0 }}>{t("unknownColumns", { count: left })}</p> : null}
      </div>
      <TableBox>
        <table className="shell-table crm-table" aria-label={t("columnsTitle", { name: file.fileName })}>
          <thead>
            <tr>
              <th scope="col">{t("column")}</th>
              <th scope="col">{t("example")}</th>
              <th scope="col">{t("fills")}</th>
            </tr>
          </thead>
          <tbody>
            {file.columns.map((column, index) => (
              <tr key={index}>
                <td data-main style={{ overflowWrap: "anywhere" }}>
                  <strong>{column.heading || `#${index + 1}`}</strong>
                </td>
                <td data-label={t("example")} style={{ overflowWrap: "anywhere" }}>
                  {column.example}
                </td>
                <td>
                  <select
                    className="ui-input"
                    aria-label={`${t("fills")}: ${column.heading || index + 1}`}
                    value={column.field ?? ""}
                    disabled={busy}
                    onChange={(event) => match(index, event.target.value || null)}
                  >
                    <option value="">{t("skip")}</option>
                    {file.fields.map((field) => (
                      <option key={field} value={field}>
                        {nameOf(file.kind, field)}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableBox>
      <div className="ui-card-body">
        {saving === null ? (
          <button type="button" className="shell-btn" data-size="sm" onClick={() => setSaving("")}>
            {t("saveMatching")}
          </button>
        ) : (
          <form
            className="ui-form"
            style={{ maxWidth: 420 }}
            onSubmit={(event) => {
              event.preventDefault();
              void save.run(saving);
            }}
          >
            <TextField label={t("matchingName")} value={saving} onChange={setSaving} error={save.fields.name} />
            <button type="submit" className="shell-btn" data-size="sm" disabled={save.busy || !saving.trim()}>
              {t("saveMatching")}
            </button>
          </form>
        )}
      </div>
    </Card>
  );
}

function Report({
  report,
  view,
  stages,
  busy,
  onStages,
}: {
  report: MoveReport;
  view: MovesView;
  stages: Record<string, string>;
  busy: boolean;
  onStages: (stages: Record<string, string>) => void;
}) {
  const t = useT("moves");
  const nameOf = useFieldName();
  return (
    <div className="ui-form" role="status">
      <TableBox>
        <table className="shell-table crm-table">
          <thead>
            <tr>
              <th scope="col">{t("kindOf")}</th>
              <th scope="col">{t("inFiles")}</th>
              <th scope="col">{t("create")}</th>
              <th scope="col">{t("already")}</th>
              <th scope="col">{t("refused")}</th>
            </tr>
          </thead>
          <tbody>
            {report.kinds.map((row) => (
              <tr key={row.kind}>
                <td data-main>
                  <strong>{t(row.kind)}</strong>
                </td>
                <td data-label={t("inFiles")}>{row.rows}</td>
                <td data-label={t("create")}>{row.create}</td>
                <td data-label={t("already")}>{row.known}</td>
                <td data-label={t("refused")}>{row.refused}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableBox>
      {report.optOuts ? <p style={{ margin: 0 }}>{t("optOuts", { count: report.optOuts })}</p> : null}
      {report.consents ? <p style={{ margin: 0 }}>{t("consents", { count: report.consents })}</p> : null}
      {report.subscribedOnly ? <p style={{ margin: 0 }}>{t("subscribedOnly", { count: report.subscribedOnly })}</p> : null}
      {report.agents.length ? <p style={{ margin: 0 }}>{t("agents", { names: report.agents.join(", ") })}</p> : null}
      {report.stages.length ? (
        <div>
          <h3 className="ui-label">{t("stages")}</h3>
          <p className="ui-hint">{t("stagesHint")}</p>
          <div className="ui-form-row">
            {report.stages.map((stage) => (
              <SelectField
                key={stage.name}
                label={t("stageRow", { name: stage.name, count: stage.count })}
                value={stage.stageId ?? ""}
                onChange={(stageId) => !busy && stageId && onStages({ ...stages, [stage.name]: stageId })}
                options={[
                  ...(stage.stageId ? [] : [{ value: "", label: t("chooseStage") }]),
                  ...view.stages.map((entry) => ({ value: entry.id, label: entry.label })),
                ]}
              />
            ))}
          </div>
        </div>
      ) : null}
      {report.refusedTotal ? (
        <div>
          <h3 className="ui-label">{t("refusedTitle", { count: report.refusedTotal })}</h3>
          <ul className="crm-plain">
            {report.refused.slice(0, SHOWN).map((entry) => (
              <li key={`${entry.fileId} ${entry.row}`}>
                {t("refusedRow", { kind: t(entry.kind), row: entry.row, reason: entry.reason })}
              </li>
            ))}
          </ul>
          <More total={report.refusedTotal} />
        </div>
      ) : null}
      {report.waitingFor.length ? (
        <p className="ui-notice">
          {t("waiting", { kinds: report.waitingFor.map((kind) => t(kind).toLowerCase()).join(", ") })} {t("waitingHint")}
        </p>
      ) : null}
      {report.missingTotal ? (
        <div>
          <h3 className="ui-label">{t("missing", { count: report.missingTotal })}</h3>
          <ul className="crm-plain">
            {report.missing.slice(0, SHOWN).map((entry, index) => (
              <li key={index}>
                {t("missingRow", {
                  kind: t(entry.kind),
                  row: entry.row,
                  name: entry.name || t("unnamed"),
                  link: nameOf(entry.kind, entry.link),
                  number: entry.number || t("nobody"),
                })}
              </li>
            ))}
          </ul>
          <More total={report.missingTotal} />
        </div>
      ) : null}
    </div>
  );
}

function More({ total }: { total: number }) {
  const t = useT("moves");
  return total > SHOWN ? <p className="muted">{t("more", { count: total - SHOWN })}</p> : null;
}

function Matchings({ list }: { list: MovesView["matchings"] }) {
  const t = useT("moves");
  const [round, setRound] = useState(0);
  const load = useSave(
    async (file: File) => {
      setRound((count) => count + 1);
      let body: object;
      try {
        body = JSON.parse(await file.text()) as object;
      } catch {
        throw new RequestError(400, "invalid", t("badMatching"));
      }
      if ((body as { format?: string } | null)?.format !== "invizocrm-matching")
        throw new RequestError(400, "invalid", t("badMatching"));
      await request("/api/moves/matchings", { body });
    },
    { done: t("matchingSaved"), refresh: [KEY], quiet: true },
  );
  const remove = useSave((id: string) => request(`/api/moves/matchings/${id}`, { method: "DELETE" }), { refresh: [KEY] });
  return (
    <Card>
      <CardHeader>{t("matchings")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p className="muted" style={{ margin: 0 }}>
          {t("matchingsHint")}
        </p>
        {list.length ? (
          <ul className="crm-plain">
            {list.map((entry) => (
              <li key={entry.id} className="ui-actions" style={{ alignItems: "center" }}>
                <span>
                  {entry.name} <span className="muted">({t(entry.kind)})</span>
                </span>
                <a className="shell-btn" data-size="sm" href={`/api/moves/matchings/${entry.id}`} download={`${entry.name}.json`}>
                  {t("download")}
                </a>
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={remove.busy}
                  onClick={async () =>
                    (await askFirst(t("removeMatchingAsk", { name: entry.name }), t("remove"))) && void remove.run(entry.id)
                  }
                >
                  {t("remove")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <Field label={t("loadMatching")} error={load.error?.message}>
          {(ids) => (
            <input
              key={round}
              {...ids}
              type="file"
              className="ui-input"
              accept=".json"
              disabled={load.busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void load.run(file);
              }}
            />
          )}
        </Field>
      </div>
    </Card>
  );
}

function Past({ moves }: { moves: MoveView[] }) {
  const t = useT("moves");
  const { date } = useFormat();
  const now = useNow();
  const undo = useSave((id: string) => request<{ removed: number }>(`/api/moves/${id}/undo`, { method: "POST" }), {
    done: (result) => t("undone", { count: result.removed }),
    refresh: [KEY, ["records"]],
  });
  return (
    <Card>
      <CardHeader>{t("past")}</CardHeader>
      {moves.map((move) => (
        <div key={move.id} className="ui-card-body ui-form">
          <p style={{ margin: 0 }}>
            <strong>{date(move.doneAt ?? move.createdAt)}</strong>{" "}
            {t("created", { count: move.report?.kinds.reduce((sum, kind) => sum + kind.create, 0) ?? 0 })}{" "}
            {move.state === "undone" ? <StatusPill>{t("undoneOn")}</StatusPill> : null}
          </p>
          <p className="muted" style={{ margin: 0 }}>
            {move.report?.kinds.map((kind) => `${t(kind.kind)}: ${kind.create}`).join(", ")}
          </p>
          <div className="ui-actions" style={{ alignItems: "center" }}>
            {move.refusedFiles.map((file) => (
              <a key={file.id} className="shell-btn" data-size="sm" href={`/api/moves/${move.id}/files/${file.id}`} download>
                {file.fileName}: {t("downloadRefused", { count: file.count })}
              </a>
            ))}
            {move.state === "done" && move.undoUntil && now && +now < Date.parse(move.undoUntil) ? (
              <>
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={undo.busy}
                  onClick={async () => (await askFirst(t("undoAsk"), t("undo"))) && void undo.run(move.id)}
                >
                  {t("undo")}
                </button>
                <span className="muted">{t("undoUntil", { date: date(move.undoUntil) })}</span>
              </>
            ) : null}
          </div>
          {move.undoReport?.kept.length ? (
            <details>
              <summary>{t("kept", { count: move.undoReport.kept.length })}</summary>
              <ul className="crm-plain">
                {move.undoReport.kept.map((entry) => (
                  <li key={entry.id}>
                    <Link className="link" href={`/${PATHS[entry.type]}/${entry.id}`}>
                      {entry.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ))}
    </Card>
  );
}
