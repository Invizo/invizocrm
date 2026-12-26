"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, StatusChip } from "@/components/invizo/support/layout";
import { formatDateTime } from "@/lib/i18n/format";
import { useLocale, useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import type { Translate } from "@/lib/i18n/translate";
import type { supportAdmin } from "@/messages/en/supportAdmin";
import type { ActionView, RunView } from "@/lib/support-bot/actions/manage";
import { MAX_PARAMS, PARAM_TYPES, type ActionParam } from "@/lib/support-bot/actions/params";
import { askFirst } from "@/components/invizo/ui/confirm";

const JSON_HEADERS = { "Content-Type": "application/json" };
type Problem = { error?: string; field?: string };
type Form = {
  id: string | null;
  name: string;
  description: string;
  kind: "READ" | "WRITE";
  url: string;
  parameters: (ActionParam & { optionsText: string })[];
};
const blank = (): Form => ({ id: null, name: "", description: "", kind: "READ", url: "", parameters: [] });
const RUN_KEYS = {
  DONE: "botRunDone",
  FAILED: "botRunFailed",
  WAITING: "botRunWaiting",
  DECLINED: "botRunDeclined",
  EXPIRED: "botRunExpired",
} as const;
const TYPE_KEYS = { string: "botTypeString", number: "botTypeNumber", boolean: "botTypeBoolean" } as const;

type T = Translate<typeof supportAdmin>;

async function request(t: T, url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: JSON_HEADERS,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => null);
  const data = (await response?.json().catch(() => null)) as Record<string, unknown> | null;
  return {
    ok: Boolean(response?.ok),
    data,
    error: (data?.error as string | undefined) ?? (response ? t("botActFailed") : t("botErrUnreachable")),
  };
}

/**
 * What the bot can look up or do for a verified visitor (add-bot-actions-github-linking). The bot tab is only shown
 * on a plan with the bot, so there is no locked state here. Each change saves at once.
 */
export function BotActionsTab({ websiteId, canEdit }: { websiteId: number; canEdit: boolean }) {
  const t = useT("supportAdmin");
  const tc = useT("common");
  const locale = useLocale();
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [actions, setActions] = useState<ActionView[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [secret, setSecret] = useState<{ name: string; value: string; copied: boolean } | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string; bad: boolean } | null>(null);
  const [testing, setTesting] = useState<{ id: string; values: Record<string, string> } | null>(null);
  const [runs, setRuns] = useState<{ id: string; state: "loading" | "error" | "ready"; rows: RunView[] } | null>(null);

  const load = useCallback(async () => {
    const result = await request(t, `/api/support/bot/actions?websiteId=${websiteId}`, "GET");
    if (!result.ok) return setState("error");
    setActions((result.data?.actions as ActionView[]) ?? []);
    setState("ready");
  }, [websiteId, t]);
  useEffect(() => {
    // The first read happens after mount so the tab can show its own loading text.
    const start = async () => void (await load());
    void start();
  }, [load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setBusy(true);
    setProblem(null);
    const parameters = form.parameters.map((p) => ({
      name: p.name.trim(),
      type: p.type,
      description: p.description.trim(),
      required: p.required,
      ...(p.type === "string" && p.optionsText.trim()
        ? {
            options: p.optionsText
              .split(",")
              .map((o) => o.trim())
              .filter(Boolean),
          }
        : {}),
    }));
    const shared = { name: form.name.trim(), description: form.description.trim(), kind: form.kind, parameters };
    const result = form.id
      ? await request(t, `/api/support/bot/actions/${form.id}`, "PATCH", {
          websiteId,
          ...shared,
          ...(form.url.trim() ? { url: form.url.trim() } : {}),
        })
      : await request(t, "/api/support/bot/actions", "POST", { websiteId, ...shared, url: form.url.trim() });
    setBusy(false);
    if (!result.ok) return setProblem({ error: result.error, field: result.data?.field as string | undefined });
    if (typeof result.data?.secret === "string") setSecret({ name: shared.name, value: result.data.secret, copied: false });
    setForm(null);
    await load();
  }

  async function act(action: ActionView, what: "pause" | "resume" | "delete" | "rotate") {
    if (what === "delete" && !(await askFirst(t("botConfirmDelete", { name: action.name }), t("botDelete")))) return;
    if (what === "rotate" && !(await askFirst(t("botConfirmRotate", { name: action.name })))) return;
    setBusy(true);
    setNotice(null);
    const base = `/api/support/bot/actions/${action.id}`;
    const result =
      what === "delete"
        ? await request(t, `${base}?websiteId=${websiteId}`, "DELETE")
        : what === "rotate"
          ? await request(t, `${base}/rotate?websiteId=${websiteId}`, "POST")
          : await request(t, base, "PATCH", { websiteId, enabled: what === "resume" });
    setBusy(false);
    if (!result.ok) return setNotice({ id: action.id, text: result.error, bad: true });
    if (what === "rotate" && typeof result.data?.secret === "string")
      setSecret({ name: action.name, value: result.data.secret, copied: false });
    await load();
  }

  async function runTest(action: ActionView) {
    if (!testing) return;
    setBusy(true);
    setNotice(null);
    const values = action.parameters
      .filter((p) => testing.values[p.name]?.trim())
      .map((p) => ({ name: p.name, value: testing.values[p.name].trim() }));
    const result = await request(t, `/api/support/bot/actions/${action.id}/test`, "POST", { websiteId, values });
    setBusy(false);
    if (!result.ok) return setNotice({ id: action.id, text: result.error, bad: true });
    const sent = result.data as { ok?: boolean; statusCode?: number | null; error?: string | null; reply?: unknown };
    setNotice({
      id: action.id,
      text: sent.ok
        ? t("botTestAnswered", { status: String(sent.statusCode), reply: JSON.stringify(sent.reply).slice(0, 300) })
        : t("botTestFailed", { error: sent.error ?? t("botTestNoAnswer") }),
      bad: !sent.ok,
    });
    setTesting(null);
    if (runs?.id === action.id) void openRuns(action.id);
  }

  async function openRuns(id: string) {
    setRuns({ id, state: "loading", rows: [] });
    const result = await request(t, `/api/support/bot/actions/${id}/runs?websiteId=${websiteId}`, "GET");
    setRuns({ id, state: result.ok ? "ready" : "error", rows: result.ok ? ((result.data?.runs as RunView[]) ?? []) : [] });
  }

  const editing = form?.id ? actions.find((a) => a.id === form.id) : null;
  const setParam = (index: number, change: Partial<Form["parameters"][number]>) =>
    form && setForm({ ...form, parameters: form.parameters.map((p, i) => (i === index ? { ...p, ...change } : p)) });

  if (state === "loading")
    return (
      <p className="support-muted" role="status">
        {t("botActLoading")}
      </p>
    );
  if (state === "error")
    return (
      <p className="support-field-error" role="alert">
        {rich(t("botActLoadFailed"), {
          retry: (words) => (
            <button
              type="button"
              className="support-link"
              onClick={() => {
                setState("loading");
                void load();
              }}
            >
              {words}
            </button>
          ),
        })}
      </p>
    );

  return (
    <>
      <Card id="actions" title={t("botOwnTitle")} sub={t("botOwnSub")} canEdit={canEdit}>
        {secret ? (
          <div className="support-secret" role="status">
            <p>{rich(t("botSecretText", { name: secret.name }), { b: (words) => <strong>{words}</strong> })}</p>
            <div className="support-btn-row">
              <code>{secret.value}</code>
              <button
                type="button"
                className="shell-btn"
                onClick={() =>
                  void navigator.clipboard.writeText(secret.value).then(
                    () => setSecret({ ...secret, copied: true }),
                    () => undefined,
                  )
                }
              >
                {secret.copied ? tc("copied") : tc("copy")}
              </button>
              <button type="button" className="shell-btn" onClick={() => setSecret(null)}>
                {t("botDone")}
              </button>
            </div>
          </div>
        ) : null}

        {actions.length ? (
          <ul className="support-rows support-endpoints">
            {actions.map((action) => (
              <li key={action.id}>
                <div className="support-rows-main">
                  <span className="support-rows-title">
                    {action.name}{" "}
                    <StatusChip tone={action.enabled ? "ok" : action.pausedReason ? "danger" : "off"}>
                      {action.enabled ? t("botOn") : t("botPaused")}
                    </StatusChip>{" "}
                    <StatusChip tone="info">{action.kind === "WRITE" ? t("botKindWrite") : t("botKindRead")}</StatusChip>
                  </span>
                  <span className="support-muted">{action.description}</span>
                  <span className="support-muted">
                    {action.urlHint} ·{" "}
                    {action.parameters.length ? action.parameters.map((p) => p.name).join(", ") : t("botNoValues")}
                  </span>
                  {action.pausedReason ? <span className="support-field-error">{action.pausedReason}</span> : null}
                  {notice?.id === action.id ? (
                    <span role="status" className={notice.bad ? "support-field-error" : "support-muted"}>
                      {notice.text}
                    </span>
                  ) : null}
                </div>
                <div className="support-btn-row">
                  <button
                    type="button"
                    className="shell-btn"
                    disabled={busy}
                    aria-expanded={testing?.id === action.id}
                    onClick={() => setTesting(testing?.id === action.id ? null : { id: action.id, values: {} })}
                  >
                    {t("botSendTest")}
                  </button>
                  <button
                    type="button"
                    className="shell-btn"
                    disabled={busy}
                    onClick={() => {
                      setProblem(null);
                      setForm({
                        id: action.id,
                        name: action.name,
                        description: action.description,
                        kind: action.kind,
                        url: "",
                        parameters: action.parameters.map((p) => ({ ...p, optionsText: p.options?.join(", ") ?? "" })),
                      });
                    }}
                  >
                    {t("botEdit")}
                  </button>
                  {action.enabled ? (
                    <button type="button" className="shell-btn" disabled={busy} onClick={() => void act(action, "pause")}>
                      {t("botPause")}
                    </button>
                  ) : (
                    <button type="button" className="shell-btn" disabled={busy} onClick={() => void act(action, "resume")}>
                      {t("botTurnOn")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="shell-btn"
                    aria-expanded={runs?.id === action.id}
                    onClick={() => (runs?.id === action.id ? setRuns(null) : void openRuns(action.id))}
                  >
                    {t("botRecentRuns")}
                  </button>
                  <button type="button" className="shell-btn" disabled={busy} onClick={() => void act(action, "rotate")}>
                    {t("botNewSecret")}
                  </button>
                  <button
                    type="button"
                    className="shell-btn"
                    data-variant="danger"
                    disabled={busy}
                    onClick={() => void act(action, "delete")}
                  >
                    {t("botDelete")}
                  </button>
                </div>
                {testing?.id === action.id ? (
                  <form
                    className="support-endpoint-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runTest(action);
                    }}
                    aria-label={t("botAriaTest", { name: action.name })}
                  >
                    <p className="support-muted">{t("botTestNote")}</p>
                    {action.parameters.map((p) => (
                      <label key={p.name} className="support-field">
                        {p.required ? t("botParamRequired", { name: p.name }) : p.name}
                        <input
                          className="support-input"
                          maxLength={500}
                          value={testing.values[p.name] ?? ""}
                          onChange={(e) => setTesting({ ...testing, values: { ...testing.values, [p.name]: e.target.value } })}
                          placeholder={
                            p.type === "number" ? t("botPhNumber") : p.type === "boolean" ? t("botPhBoolean") : p.description
                          }
                        />
                      </label>
                    ))}
                    <div className="support-btn-row">
                      <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
                        {busy ? t("botSending") : t("botSendTest")}
                      </button>
                      <button type="button" className="shell-btn" onClick={() => setTesting(null)}>
                        {tc("cancel")}
                      </button>
                    </div>
                  </form>
                ) : null}
                {runs?.id === action.id ? (
                  <div className="support-deliveries" aria-live="polite">
                    {runs.state === "loading" ? (
                      <p className="support-muted">{t("botRunsLoading", { name: action.name })}</p>
                    ) : null}
                    {runs.state === "error" ? (
                      <p className="support-field-error">
                        {rich(t("botRunsFailed"), {
                          retry: (words) => (
                            <button type="button" className="support-link" onClick={() => void openRuns(action.id)}>
                              {words}
                            </button>
                          ),
                        })}
                      </p>
                    ) : null}
                    {runs.state === "ready" && !runs.rows.length ? (
                      <p className="support-muted">{t("botRunsNone", { name: action.name })}</p>
                    ) : null}
                    {runs.state === "ready" && runs.rows.length ? (
                      <table>
                        <caption className="sr-only">{t("botRunsCaption", { name: action.name })}</caption>
                        <thead>
                          <tr>
                            <th scope="col">{t("botColWhen")}</th>
                            <th scope="col">{t("botColResult")}</th>
                            <th scope="col">{t("botColAnswer")}</th>
                            <th scope="col">{t("botColValues")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.rows.map((row) => (
                            <tr key={row.id}>
                              <td>
                                {formatDateTime(locale, row.at)}
                                {row.test ? t("botTestSuffix") : ""}
                              </td>
                              <td>{row.status in RUN_KEYS ? t(RUN_KEYS[row.status as keyof typeof RUN_KEYS]) : row.status}</td>
                              <td>
                                {row.statusCode ? `HTTP ${row.statusCode}` : (row.error ?? "")}
                                {row.durationMs ? `, ${row.durationMs} ms` : ""}
                              </td>
                              <td>
                                {Object.entries(row.arguments)
                                  .map(([k, v]) => `${k}: ${String(v)}`)
                                  .join(", ")}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="support-muted">{t("botNoActions")}</p>
        )}

        {form ? (
          <form
            className="support-endpoint-form"
            onSubmit={(event) => void submit(event)}
            aria-label={editing ? t("botAriaEdit", { name: editing.name }) : t("botAriaAddAction")}
          >
            <label className="support-field">
              {t("botFieldName")}
              <input
                className="support-input"
                required
                maxLength={60}
                autoFocus
                value={form.name}
                aria-invalid={problem?.field === "name" || undefined}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder={t("botPhActionName")}
              />
            </label>
            <label className="support-field">
              {t("botWhenUse")}
              <textarea
                className="support-input"
                required
                minLength={10}
                maxLength={400}
                rows={2}
                value={form.description}
                aria-invalid={problem?.field === "description" || undefined}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder={t("botPhDescription")}
              />
            </label>
            <fieldset className="support-endpoint-events">
              <legend>{t("botLegendWhat")}</legend>
              <label className="support-check">
                <input
                  type="radio"
                  name="action-kind"
                  checked={form.kind === "READ"}
                  onChange={() => setForm({ ...form, kind: "READ" })}
                />
                <span>
                  <strong>{t("botKindRead")}</strong> <span className="support-muted">{t("botKindReadHint")}</span>
                </span>
              </label>
              <label className="support-check">
                <input
                  type="radio"
                  name="action-kind"
                  checked={form.kind === "WRITE"}
                  onChange={() => setForm({ ...form, kind: "WRITE" })}
                />
                <span>
                  <strong>{t("botKindWrite")}</strong> <span className="support-muted">{t("botKindWriteHint")}</span>
                </span>
              </label>
            </fieldset>
            <label className="support-field">
              {t("botFieldAddressUrl")}
              <input
                type="url"
                className="support-input"
                required={!editing}
                autoComplete="off"
                value={form.url}
                aria-invalid={problem?.field === "url" || undefined}
                aria-describedby="action-url-help"
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                placeholder={editing ? t("botAddressSaved", { hint: editing.urlHint }) : "https://example.com/invizo/actions"}
              />
              <span id="action-url-help" className="support-muted">
                {t("botAddressHelp")}
              </span>
            </label>
            <fieldset className="support-endpoint-events">
              <legend>{t("botLegendValues")}</legend>
              {form.parameters.length ? null : <p className="support-muted">{t("botValuesNone")}</p>}
              {form.parameters.map((p, index) => (
                <div key={index} className="support-param-row" role="group" aria-label={t("botAriaValue", { n: index + 1 })}>
                  <label className="support-field">
                    {t("botFieldName")}
                    <input
                      className="support-input"
                      required
                      maxLength={40}
                      value={p.name}
                      onChange={(e) => setParam(index, { name: e.target.value })}
                      placeholder={t("botPhParamName")}
                    />
                  </label>
                  <label className="support-field">
                    {t("botParamType")}
                    <select
                      className="shell-select"
                      value={p.type}
                      onChange={(e) => setParam(index, { type: e.target.value as ActionParam["type"] })}
                    >
                      {PARAM_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {t(TYPE_KEYS[type])}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="support-field">
                    {t("botParamWhat")}
                    <input
                      className="support-input"
                      required
                      maxLength={200}
                      value={p.description}
                      onChange={(e) => setParam(index, { description: e.target.value })}
                      placeholder={t("botPhParamWhat")}
                    />
                  </label>
                  {p.type === "string" ? (
                    <label className="support-field">
                      {t("botParamChoices")}
                      <input
                        className="support-input"
                        value={p.optionsText}
                        onChange={(e) => setParam(index, { optionsText: e.target.value })}
                        placeholder={t("botPhParamChoices")}
                      />
                    </label>
                  ) : null}
                  <label className="support-check">
                    <input
                      type="checkbox"
                      checked={p.required}
                      onChange={(e) => setParam(index, { required: e.target.checked })}
                    />
                    <span>{t("botRequired")}</span>
                  </label>
                  <button
                    type="button"
                    className="shell-btn"
                    onClick={() => setForm({ ...form, parameters: form.parameters.filter((_, i) => i !== index) })}
                  >
                    {t("botRemoveValue", { n: index + 1 })}
                  </button>
                </div>
              ))}
              {form.parameters.length < MAX_PARAMS ? (
                <button
                  type="button"
                  className="shell-btn"
                  onClick={() =>
                    setForm({
                      ...form,
                      parameters: [
                        ...form.parameters,
                        { name: "", type: "string", description: "", required: true, optionsText: "" },
                      ],
                    })
                  }
                >
                  {t("botAddValue")}
                </button>
              ) : null}
            </fieldset>
            {problem?.error ? (
              <p role="alert" className="support-error">
                {problem.error}
              </p>
            ) : null}
            <div className="support-btn-row">
              <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
                {busy ? t("botSaving") : editing ? tc("save") : t("botAddAction")}
              </button>
              <button
                type="button"
                className="shell-btn"
                onClick={() => {
                  setForm(null);
                  setProblem(null);
                }}
              >
                {tc("cancel")}
              </button>
            </div>
          </form>
        ) : canEdit ? (
          <div className="support-btn-row">
            <button
              type="button"
              className="shell-btn"
              onClick={() => {
                setProblem(null);
                setForm(blank());
              }}
            >
              {t("botAddAnAction")}
            </button>
          </div>
        ) : null}
      </Card>
    </>
  );
}
