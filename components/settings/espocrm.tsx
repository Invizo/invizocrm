"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { TableBox } from "@/components/invizo/ui/table-box";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { CONSENT_FIELDS, definitionOf } from "@/lib/moves/espocrm/suggest";
import {
  isMapped,
  isOldType,
  OLD_TYPES,
  type Count,
  type EspoView,
  type Found,
  type FoundType,
  type MappedType,
  type Mapping,
  type OldName,
  type OldType,
  type RunView,
} from "@/lib/moves/espocrm/types";

const KEY = ["moves", "espocrm"];
const PATH = "/api/moves/espocrm";
const SHOWN = 20;
const running = (view: EspoView | undefined) => view?.runs[0]?.state === "running";

export function EspoCrm() {
  const t = useT("moves");
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => request<EspoView>(PATH),
    refetchInterval: ({ state }) => (running(state.data) ? 2500 : false),
  });
  return (
    <QueryState query={query} what={t("espoTitle")}>
      {(view) => (view.connection?.found ? <Connected view={view} found={view.connection.found} /> : <Connect view={view} />)}
    </QueryState>
  );
}

function Connect({ view, onDone }: { view: EspoView; onDone?: () => void }) {
  const t = useT("moves");
  const [address, setAddress] = useState(view.connection?.address ?? "");
  const [key, setKey] = useState("");
  const connect = useSave(() => request(`${PATH}/connection`, { method: "PUT", body: { address, ...(key ? { key } : {}) } }), {
    ...{ done: t("espoConnected"), refresh: [KEY], quiet: true },
    onDone,
  });
  return (
    <Card>
      <CardHeader>{t("espoTitle")}</CardHeader>
      <form
        className="ui-card-body ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void connect.run();
        }}
      >
        <p className="muted" style={{ margin: 0 }}>
          {t("espoBody")}
        </p>
        <p className="muted" style={{ margin: 0 }}>
          {t("espoKeyHow")}
        </p>
        <div className="ui-form-row">
          <TextField
            label={t("espoAddress")}
            value={address}
            onChange={setAddress}
            placeholder="https://crm.example.com"
            inputMode="url"
            required
            error={connect.fields.address}
          />
          <TextField
            label={t("espoKey")}
            type="password"
            autoComplete="off"
            value={key}
            onChange={setKey}
            required={!view.connection}
            hint={view.connection ? t("espoKeyKept", { hint: view.connection.keyHint }) : undefined}
            error={connect.fields.key}
          />
        </div>
        {connect.error && !Object.keys(connect.fields).length ? (
          <p className="ui-error" role="alert">
            {connect.error.message}
          </p>
        ) : null}
        <div className="ui-actions">
          <button type="submit" className="shell-btn" data-variant="primary" disabled={connect.busy}>
            {connect.busy ? t("espoChecking") : t("espoConnect")}
          </button>
          {onDone ? (
            <button type="button" className="shell-btn" onClick={onDone}>
              {t("espoCancel")}
            </button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function Connected({ view, found }: { view: EspoView; found: Found }) {
  const t = useT("moves");
  const { date } = useFormat();
  const [editing, setEditing] = useState(false);
  const { address, mapping } = view.connection!;
  const locked = running(view);
  const again = useSave(() => request(`${PATH}/connection`, { method: "POST" }), { done: t("espoChecked"), refresh: [KEY] });
  const leave = useSave(() => request(`${PATH}/connection`, { method: "DELETE" }), { refresh: [KEY] });
  const change = useSave((body: Mapping) => request(`${PATH}/mapping`, { method: "PATCH", body }), { refresh: [KEY] });
  const start = useSave((body: { kind: RunView["kind"]; without?: boolean }) => request(`${PATH}/runs`, { body }), {
    refresh: [KEY],
  });
  const out = mapping.leaveOut ?? [];
  const closed = found.types.filter((type) => type.state === "no_access" && !out.includes(type.type));
  const busy = locked || again.busy || leave.busy || change.busy || start.busy;
  const names = closed.map((type) => t(`old_${type.type}`)).join(", ");
  const tried = view.runs.some((run) => run.kind === "trial" && run.state === "done");
  const brought = view.runs.some((run) => run.kind !== "trial");

  const begin = async (kind: RunView["kind"]) => {
    if (closed.length && !(await askFirst(t("espoWithoutAsk", { names }), t("espoWithout"), "plain"))) return;
    if (kind !== "trial" && !(await askFirst(t(tried ? "espoImportAsk" : "espoImportFirstAsk"), t("bring"), "plain"))) return;
    await start.run({ kind, without: closed.length > 0 });
  };

  if (editing) return <Connect view={view} onDone={() => setEditing(false)} />;
  return (
    <>
      <Card>
        <CardHeader
          actions={
            <>
              <button type="button" className="shell-btn" data-size="sm" disabled={busy} onClick={() => setEditing(true)}>
                {t("espoEdit")}
              </button>
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                disabled={busy}
                onClick={async () => (await askFirst(t("espoLeaveAsk"), t("espoLeave"))) && void leave.run()}
              >
                {t("espoLeave")}
              </button>
            </>
          }
        >
          {t("espoTitle")}
        </CardHeader>
        <div className="ui-card-body ui-form">
          <p style={{ margin: 0, overflowWrap: "anywhere" }}>
            {address} <span className="muted">{t("espoCheckedOn", { date: date(found.at) })}</span>
          </p>
          {closed.length ? (
            <p className="ui-notice" role="status">
              {t("espoClosed", { names })}
            </p>
          ) : null}
          {found.seesUsers ? null : <p className="ui-notice">{t("espoNoUsers")}</p>}
        </div>
        <Types types={found.types} out={out} busy={busy} onChange={(leaveOut) => void change.run({ leaveOut })} />
        <div className="ui-card-body ui-form">
          <Matching view={view} found={found} mapping={mapping} busy={busy} save={(body) => void change.run(body)} />
          <p className="muted" style={{ margin: 0 }}>
            {t("espoPromise")}
          </p>
          <div className="ui-actions">
            <button
              type="button"
              className="shell-btn"
              data-variant={tried ? undefined : "primary"}
              disabled={busy}
              onClick={() => void begin("trial")}
            >
              {tried ? t("tryAgain") : t("tryNow")}
            </button>
            <button
              type="button"
              className="shell-btn"
              data-variant={tried ? "primary" : undefined}
              disabled={busy}
              onClick={() => void begin("import")}
            >
              {brought ? t("espoSecond") : t("bring")}
            </button>
            <button type="button" className="shell-btn" disabled={busy} onClick={() => void again.run()}>
              {again.busy ? t("espoChecking") : t("espoAgain")}
            </button>
          </div>
        </div>
      </Card>
      {view.runs.map((run, index) => (
        <Run key={run.id} run={run} latest={index === 0} busy={busy} onRetry={() => void begin("retry")} />
      ))}
    </>
  );
}

function Types({
  types,
  out,
  busy,
  onChange,
}: {
  types: FoundType[];
  out: OldType[];
  busy: boolean;
  onChange: (out: OldType[]) => void;
}) {
  const t = useT("moves");
  const { number } = useFormat();
  return (
    <TableBox busy={busy}>
      <table className="shell-table crm-table" aria-label={t("espoTypes")}>
        <thead>
          <tr>
            <th scope="col">{t("espoTypes")}</th>
            <th scope="col">{t("espoRights")}</th>
            <th scope="col">{t("espoThere")}</th>
          </tr>
        </thead>
        <tbody>
          {types.map(({ type, state, total }) => (
            <tr key={type}>
              <td data-main>
                {state === "ok" ? (
                  <label className="ui-check">
                    <input
                      type="checkbox"
                      checked={!out.includes(type)}
                      disabled={busy}
                      onChange={(event) =>
                        onChange(event.target.checked ? out.filter((entry) => entry !== type) : [...out, type])
                      }
                    />
                    <span>{t(`old_${type}`)}</span>
                  </label>
                ) : (
                  t(`old_${type}`)
                )}
              </td>
              <td data-label={t("espoRights")}>
                {state === "no_access" ? (
                  <StatusPill tone="warning">{t("espo_no_access")}</StatusPill>
                ) : (
                  <span className="muted">{t(`espo_${state}`)}</span>
                )}
              </td>
              <td data-label={t("espoThere")}>{state !== "ok" ? "" : total === null ? t("espoNotCounted") : number(total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

type MatchingProps = { view: EspoView; found: Found; mapping: Mapping; busy: boolean; save: (body: Mapping) => void };

function Matching({ view, found, mapping, busy, save }: MatchingProps) {
  const t = useT("moves");
  const used = found.types.filter(
    (type): type is FoundType & { type: MappedType } =>
      isMapped(type.type) && type.state === "ok" && type.fields.length > 0 && !mapping.leaveOut?.includes(type.type),
  );
  const stages = Object.fromEntries(found.stages.map((name) => [name, name]));
  const open = found.stages.filter((name) => !mapping.stages?.[name]).length;
  return (
    <>
      {found.users.length ? (
        <details>
          <summary>{t("espoPeople", { count: found.users.length })}</summary>
          <p className="muted">{t("espoPeopleHint")}</p>
          <Choices
            names={Object.fromEntries(found.users.map((user) => [user.id, nameWithEmail(user)]))}
            chosen={mapping.users ?? {}}
            none={t("espoToMe")}
            options={view.members.map(({ id, name }) => ({ value: id, label: name }))}
            busy={busy}
            onChange={(users) => save({ users })}
          />
        </details>
      ) : null}
      {found.teams.length ? (
        <details>
          <summary>{t("espoTeams", { count: found.teams.length })}</summary>
          <Choices
            names={Object.fromEntries(found.teams.map((team) => [team.id, team.name]))}
            chosen={mapping.teams ?? {}}
            none={t("espoNoTeam")}
            options={view.teams.map(({ id, name }) => ({ value: id, label: name }))}
            busy={busy}
            onChange={(teams) => save({ teams })}
          />
        </details>
      ) : null}
      {found.stages.length ? (
        <details open={open > 0}>
          <summary>{t("espoStages", { count: found.stages.length })}</summary>
          {open ? <p className="ui-notice">{t("espoStagesOpen", { count: open })}</p> : null}
          <Choices
            names={stages}
            chosen={mapping.stages ?? {}}
            none={t("chooseStage")}
            options={view.stages.map(({ id, label }) => ({ value: id, label }))}
            busy={busy}
            onChange={(next) => save({ stages: next })}
          />
        </details>
      ) : null}
      {used.map((type) => (
        <Fields key={type.type} type={type} view={view} mapping={mapping} busy={busy} save={save} />
      ))}
    </>
  );
}

const nameWithEmail = (user: OldName) => (user.email ? `${user.name} (${user.email})` : user.name);

function Choices({
  names,
  chosen,
  none,
  options,
  busy,
  onChange,
}: {
  names: Record<string, string>;
  chosen: Record<string, string>;
  none: string;
  options: { value: string; label: string }[];
  busy: boolean;
  onChange: (chosen: Record<string, string>) => void;
}) {
  return (
    <div className="ui-form-row" style={{ marginTop: 12 }}>
      {Object.entries(names).map(([id, name]) => (
        <SelectField
          key={id}
          label={name}
          value={chosen[id] ?? ""}
          disabled={busy}
          onChange={(value) => onChange({ ...chosen, [id]: value })}
          options={[{ value: "", label: none }, ...options]}
        />
      ))}
    </div>
  );
}

function Fields({
  type: { type, fields },
  view,
  mapping,
  busy,
  save,
}: Omit<MatchingProps, "found"> & { type: FoundType & { type: MappedType } }) {
  const t = useT("moves");
  const r = useT("records");
  const chosen = mapping.fields?.[type] ?? {};
  const nameOf = (field: string) => {
    if ((CONSENT_FIELDS as readonly string[]).includes(field)) return t(field as "agreed");
    return r((definitionOf(type).fields.find((entry) => entry.name === field)?.label ?? "name") as "name");
  };
  const options = [
    { value: "keep", label: t("keep") },
    { value: "", label: t("skip") },
    ...view.targets[type].map((field) => ({ value: field, label: nameOf(field) })),
  ];
  const choose = (name: string, target: string) => {
    const next = Object.fromEntries(
      // A field here holds one of theirs, so choosing it frees it elsewhere.
      Object.entries(chosen).map(([other, value]) => [other, target && target !== "keep" && value === target ? "keep" : value]),
    );
    save({ fields: { [type]: { ...next, [name]: target } } });
  };
  return (
    <details>
      <summary>{t("espoFields", { name: t(`old_${type}`), count: fields.length })}</summary>
      <TableBox busy={busy}>
        <table className="shell-table crm-table" aria-label={t("columnsTitle", { name: t(`old_${type}`) })}>
          <thead>
            <tr>
              <th scope="col">{t("espoField")}</th>
              <th scope="col">{t("fills")}</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => (
              <tr key={field.name}>
                <td data-main style={{ overflowWrap: "anywhere" }}>
                  {field.name}
                </td>
                <td>
                  <select
                    className="ui-input"
                    aria-label={`${t("fills")}: ${field.name}`}
                    value={chosen[field.name] ?? field.suggested}
                    disabled={busy}
                    onChange={(event) => choose(field.name, event.target.value)}
                  >
                    {options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableBox>
    </details>
  );
}

const NUMBERS = ["read", "created", "changed", "same", "linked", "gone", "refused"] as const satisfies (keyof Count)[];

function Run({ run, latest, busy, onRetry }: { run: RunView; latest: boolean; busy: boolean; onRetry: () => void }) {
  const t = useT("moves");
  const { dateTime, number } = useFormat();
  const change = useSave(
    (action: "stop" | "continue") => request(`${PATH}/runs/${run.id}`, { method: "PATCH", body: { action } }),
    {
      refresh: [KEY, ["records"]],
    },
  );
  const kinds = [...OLD_TYPES, "Note", "File", "OptOut"] as const;
  const rows = kinds.flatMap((kind) => (run.counts[kind] ? [{ kind, count: run.counts[kind] }] : []));
  // Columns that are empty everywhere only make the table wide.
  const columns = NUMBERS.filter((name) => name === "read" || name === "created" || rows.some(({ count }) => count[name] > 0));
  const body = (
    <>
      <div className="ui-card-body ui-form">
        <div role="status">
          {run.state === "running" ? (
            <p style={{ margin: 0 }}>
              {run.now ? t(run.kind === "trial" ? "espoTrying" : "espoBringing", { name: t(`old_${run.now}`) }) : t("espoFiles")}
            </p>
          ) : null}
          {run.state === "stopped" ? (
            <p className="ui-notice" style={{ margin: 0 }}>
              {run.problem ? `${run.problem} ` : ""}
              {t("espoStopped")}
            </p>
          ) : null}
          {run.state === "done" ? (
            <p style={{ margin: 0 }}>{t(run.kind === "trial" ? "espoTrialDone" : "espoImportDone")}</p>
          ) : null}
        </div>
        {run.state !== "done" || run.canRetry ? (
          <div className="ui-actions">
            {run.state === "running" ? (
              <button type="button" className="shell-btn" disabled={change.busy} onClick={() => void change.run("stop")}>
                {t("espoStop")}
              </button>
            ) : null}
            {run.state === "stopped" && latest ? (
              <button
                type="button"
                className="shell-btn"
                data-variant="primary"
                disabled={busy || change.busy}
                onClick={() => void change.run("continue")}
              >
                {t("espoContinue")}
              </button>
            ) : null}
            {run.state === "done" && run.canRetry ? (
              <button type="button" className="shell-btn" disabled={busy} onClick={onRetry}>
                {t("espoRetry")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {rows.length ? (
        <TableBox>
          <table className="shell-table crm-table" aria-label={t("result")}>
            <thead>
              <tr>
                <th scope="col">{t("kindOf")}</th>
                {columns.map((name) => (
                  <th key={name} scope="col">
                    {t(`espo_${name}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ kind, count }) => (
                <tr key={kind}>
                  <td data-main>{t(`old_${kind}`)}</td>
                  {columns.map((name) => (
                    <td key={name} data-label={t(`espo_${name}`)}>
                      {number(count[name])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      ) : null}
      {run.problemTotal ? (
        <div className="ui-card-body ui-form">
          <h3 className="ui-label">{t("espoProblems", { count: run.problemTotal })}</h3>
          <ul className="crm-plain">
            {run.problems.slice(0, SHOWN).map((entry) => (
              <li key={`${entry.type}-${entry.id}-${entry.reason}`} style={{ overflowWrap: "anywhere" }}>
                {isOldType(entry.type) || entry.type === "Note" || entry.type === "File" ? t(`old_${entry.type}`) : entry.type}
                {": "}
                {entry.name || t("unnamed")}. {entry.reason}
              </li>
            ))}
          </ul>
          {run.problemTotal > SHOWN ? <p className="muted">{t("more", { count: run.problemTotal - SHOWN })}</p> : null}
          <div className="ui-actions">
            <a className="shell-btn" data-size="sm" href={`${PATH}/runs/${run.id}`} download>
              {t("espoDownload")}
            </a>
          </div>
        </div>
      ) : null}
    </>
  );
  const title = `${t(`espoRun_${run.kind}`)}, ${dateTime(run.startedAt)}`;
  return (
    <Card>
      {latest ? (
        <>
          <CardHeader>{title}</CardHeader>
          {body}
        </>
      ) : (
        <details>
          <summary className="ui-card-body">{title}</summary>
          {body}
        </details>
      )}
    </Card>
  );
}
