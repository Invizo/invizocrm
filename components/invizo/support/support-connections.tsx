"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, StatusChip } from "@/components/invizo/support/layout";
import type { DeliveryView, EndpointView } from "@/lib/support/event-endpoints";
import { eventsFor, type SupportEventType } from "@/lib/support/event-types";
import { formatDateTime } from "@/lib/i18n/format";
import { useLocale, useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { askFirst } from "@/components/invizo/ui/confirm";

const JSON_HEADERS = { "Content-Type": "application/json" };
type Slack = "slack";
type Website = { id: number; name: string };
type Problem = { error?: string; field?: string };

const COPY = {
  slack: {
    id: "slack",
    titleKey: "settingsSecSlack",
    subKey: "settingsSlackSub",
    emptyKey: "settingsSlackEmpty",
    addKey: "settingsSlackAdd",
    submitKey: "settingsSlackSubmit",
    urlKey: "settingsSlackUrl",
    urlHelpKey: "settingsSlackUrlHelp",
    urlExample: "https://hooks.slack.com/services/…",
  },
} as const;

const RESULT_KEYS = {
  pending: "settingsResultWaiting",
  delivered: "settingsResultDelivered",
  failed: "settingsResultFailed",
  blocked: "settingsResultBlocked",
} as const;

/** Label and hint keys for each event, so the lists in lib/support/event-types.ts can stay plain data. */
const EVENT_KEYS: Record<
  Slack,
  Partial<Record<SupportEventType, "settingsEvSlCreated" | "settingsEvSlHandover" | "settingsEvSlAssigned" | "settingsEvSlDue">>
> = {
  slack: {
    "conversation.created": "settingsEvSlCreated",
    "conversation.handover": "settingsEvSlHandover",
    "conversation.assigned": "settingsEvSlAssigned",
    "conversation.first_reply_due": "settingsEvSlDue",
  },
};

type FormState = { id: string | null; name: string; url: string; websiteId: string; events: string[]; includePreview: boolean };
const emptyForm = (kind: Slack): FormState => ({
  id: null,
  name: "",
  url: "",
  websiteId: "",
  events: eventsFor(kind).map((event) => event.type),
  includePreview: true,
});

/** Slack in Support › Settings. Each change saves at once; nothing here waits for "Save changes". */
export function SupportConnections({ endpoints, websites }: { endpoints: EndpointView[] | null; websites: Website[] }) {
  const t = useT("supportAdmin");
  // A member who cannot edit Support settings is not shown where events go.
  if (!endpoints) return null;
  return (
    <>
      <Card id="webhooks" title={t("settingsSecWebhooks")} sub={t("settingsWebhookSub")}>
        <p>
          <Link href="/developers/api#webhooks" className="shell-btn">
            {t("settingsWebhookOpen")}
          </Link>
        </p>
      </Card>
      <ConnectionCard kind="slack" endpoints={endpoints.filter((endpoint) => endpoint.kind === "slack")} websites={websites} />
    </>
  );
}

function ConnectionCard({ kind, endpoints, websites }: { kind: Slack; endpoints: EndpointView[]; websites: Website[] }) {
  const router = useRouter();
  const t = useT("supportAdmin");
  const tc = useT("common");
  const locale = useLocale();
  const copy = COPY[kind];
  const events = eventsFor(kind).map((event) => {
    const key = EVENT_KEYS[kind][event.type];
    return key ? { ...event, label: t(`${key}Label`), hint: t(`${key}Hint`) } : event;
  });
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string; bad: boolean } | null>(null);
  const [log, setLog] = useState<{ id: string; state: "loading" | "error" | "ready"; rows: DeliveryView[] } | null>(null);
  const nameOf = (websiteId: number | null) =>
    websiteId === null
      ? t("settingsAllWebsites")
      : (websites.find((website) => website.id === websiteId)?.name ?? t("settingsWebsiteRemoved"));

  async function request(url: string, method: string, body?: unknown) {
    const response = await fetch(url, {
      method,
      headers: JSON_HEADERS,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as Record<string, unknown> | null;
    return {
      ok: Boolean(response?.ok),
      data,
      error: (data?.error as string | undefined) ?? (response ? t("settingsRetryFailed") : t("settingsNoServer")),
    };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    if (!form.events.length) return setProblem({ error: t("settingsPickEvent"), field: "events" });
    setBusy(true);
    setProblem(null);
    const shared = {
      name: form.name.trim(),
      events: form.events,
      websiteId: form.websiteId ? Number(form.websiteId) : null,
      includePreview: form.includePreview,
    };
    // When editing, an empty address keeps the saved one: it is never sent back to the browser to prefill.
    const result = form.id
      ? await request(`/api/support/endpoints/${form.id}`, "PATCH", {
          ...shared,
          ...(form.url.trim() ? { url: form.url.trim() } : {}),
        })
      : await request("/api/support/endpoints", "POST", { kind, url: form.url.trim(), ...shared });
    setBusy(false);
    if (!result.ok) return setProblem({ error: result.error, field: result.data?.field as string | undefined });
    setForm(null);
    router.refresh();
  }

  async function act(endpoint: EndpointView, what: "pause" | "resume" | "delete" | "test") {
    if (what === "delete" && !(await askFirst(t("settingsConfirmDelete", { name: endpoint.name }), t("settingsDelete")))) return;
    setBusy(true);
    setNotice(null);
    const base = `/api/support/endpoints/${endpoint.id}`;
    const result =
      what === "delete"
        ? await request(base, "DELETE")
        : what === "test"
          ? await request(`${base}/test`, "POST")
          : await request(base, "PATCH", { active: what === "resume" });
    setBusy(false);
    if (!result.ok) return setNotice({ id: endpoint.id, text: result.error, bad: true });
    if (what === "test") {
      const sent = result.data as { ok?: boolean; statusCode?: number | null; error?: string | null };
      setNotice({
        id: endpoint.id,
        text: sent.ok
          ? t("settingsTestDelivered", { status: String(sent.statusCode) })
          : t("settingsTestFailedWith", { error: sent.error ?? t("settingsNoAnswer") }),
        bad: !sent.ok,
      });
      if (log?.id === endpoint.id) void openLog(endpoint.id);
    }
    router.refresh();
  }

  async function openLog(id: string) {
    setLog({ id, state: "loading", rows: [] });
    const result = await request(`/api/support/endpoints/${id}/deliveries`, "GET");
    setLog({
      id,
      state: result.ok ? "ready" : "error",
      rows: result.ok ? ((result.data?.deliveries as DeliveryView[] | undefined) ?? []) : [],
    });
  }

  const editing = form?.id ? endpoints.find((endpoint) => endpoint.id === form.id) : null;
  return (
    <Card
      id={copy.id}
      title={t(copy.titleKey)}
      sub={t(copy.subKey)}
      actions={
        endpoints.length ? (
          <StatusChip tone={endpoints.some((endpoint) => endpoint.active) ? "ok" : "off"}>
            {t("settingsCountOn", { count: endpoints.filter((endpoint) => endpoint.active).length })}
          </StatusChip>
        ) : null
      }
    >
      {endpoints.length ? (
        <ul className="support-rows support-endpoints">
          {endpoints.map((endpoint) => (
            <li key={endpoint.id}>
              <div className="support-rows-main">
                <span className="support-rows-title">
                  {endpoint.name}{" "}
                  <StatusChip tone={endpoint.active ? "ok" : endpoint.pausedReason ? "danger" : "off"}>
                    {endpoint.active ? t("settingsOn") : t("settingsPaused")}
                  </StatusChip>
                </span>
                <span className="support-muted">
                  {endpoint.urlHint} · {nameOf(endpoint.websiteId)} ·{" "}
                  {events
                    .filter((event) => endpoint.events.includes(event.type))
                    .map((event) => event.label)
                    .join(", ")}
                  {` · ${endpoint.includePreview ? t("settingsWithPreview") : t("settingsNoPreview")}`}
                </span>
                {endpoint.pausedReason ? <span className="support-field-error">{endpoint.pausedReason}</span> : null}
                {notice?.id === endpoint.id ? (
                  <span role="status" className={notice.bad ? "support-field-error" : "support-muted"}>
                    {notice.text}
                  </span>
                ) : null}
              </div>
              <div className="support-btn-row">
                <button type="button" className="shell-btn" disabled={busy} onClick={() => void act(endpoint, "test")}>
                  {t("settingsSendTest")}
                </button>
                <button
                  type="button"
                  className="shell-btn"
                  disabled={busy}
                  onClick={() => {
                    setProblem(null);
                    setForm({
                      id: endpoint.id,
                      name: endpoint.name,
                      url: "",
                      websiteId: endpoint.websiteId === null ? "" : String(endpoint.websiteId),
                      events: endpoint.events,
                      includePreview: endpoint.includePreview,
                    });
                  }}
                >
                  {t("settingsEdit")}
                </button>
                {endpoint.active ? (
                  <button type="button" className="shell-btn" disabled={busy} onClick={() => void act(endpoint, "pause")}>
                    {t("settingsPause")}
                  </button>
                ) : (
                  <button type="button" className="shell-btn" disabled={busy} onClick={() => void act(endpoint, "resume")}>
                    {t("settingsTurnOnEndpoint")}
                  </button>
                )}
                <button
                  type="button"
                  className="shell-btn"
                  aria-expanded={log?.id === endpoint.id}
                  onClick={() => (log?.id === endpoint.id ? setLog(null) : void openLog(endpoint.id))}
                >
                  {t("settingsDeliveries")}
                </button>
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => void act(endpoint, "delete")}
                >
                  {t("settingsDelete")}
                </button>
              </div>
              {log?.id === endpoint.id ? (
                <div className="support-deliveries" aria-live="polite">
                  {log.state === "loading" ? (
                    <p className="support-muted">{t("settingsLoadingDeliveries", { name: endpoint.name })}</p>
                  ) : null}
                  {log.state === "error" ? (
                    <p className="support-field-error">
                      {rich(t("settingsDeliveriesError"), {
                        retry: (words) => (
                          <button type="button" className="support-link" onClick={() => void openLog(endpoint.id)}>
                            {words}
                          </button>
                        ),
                      })}
                    </p>
                  ) : null}
                  {log.state === "ready" && !log.rows.length ? (
                    <p className="support-muted">{t("settingsDeliveriesEmpty", { name: endpoint.name })}</p>
                  ) : null}
                  {log.state === "ready" && log.rows.length ? (
                    <table>
                      <caption className="sr-only">{t("settingsDeliveriesCaption", { name: endpoint.name })}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t("settingsColEvent")}</th>
                          <th scope="col">{t("settingsColWhen")}</th>
                          <th scope="col">{t("settingsColResult")}</th>
                          <th scope="col">{t("settingsColAnswer")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {log.rows.map((row) => (
                          <tr key={row.id}>
                            <td>
                              {row.eventType}
                              {row.isTest ? ` ${t("settingsTestMark")}` : ""}
                            </td>
                            <td>{formatDateTime(locale, row.createdAt)}</td>
                            <td>
                              {row.status in RESULT_KEYS ? t(RESULT_KEYS[row.status as keyof typeof RESULT_KEYS]) : row.status}
                              {row.attempts > 1 ? t("settingsTries", { count: row.attempts }) : ""}
                            </td>
                            <td>
                              {row.lastStatusCode ? t("settingsHttpStatus", { code: row.lastStatusCode }) : (row.lastError ?? "")}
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
        <p className="support-muted">{t(copy.emptyKey)}</p>
      )}

      {form ? (
        <form
          className="support-endpoint-form"
          onSubmit={(event) => void submit(event)}
          aria-label={editing ? t("settingsEditNamed", { name: editing.name }) : t(copy.addKey)}
        >
          <label className="support-field">
            {t("settingsName")}
            <input
              className="support-input"
              required
              maxLength={60}
              autoFocus
              value={form.name}
              aria-invalid={problem?.field === "name" || undefined}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="#support"
            />
          </label>
          <label className="support-field">
            {t(copy.urlKey)}
            <input
              type="url"
              className="support-input"
              required={!editing}
              autoComplete="off"
              value={form.url}
              aria-invalid={problem?.field === "url" || undefined}
              aria-describedby={`${copy.id}-url-help`}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
              placeholder={editing ? t("settingsUrlSavedPlaceholder", { hint: editing.urlHint }) : copy.urlExample}
            />
            <span id={`${copy.id}-url-help`} className="support-muted">
              {t(copy.urlHelpKey)} {t("settingsUrlStored")}
            </span>
          </label>
          <label className="support-field">
            {t("settingsWebsite")}
            <select
              className="shell-select"
              value={form.websiteId}
              onChange={(e) => setForm({ ...form, websiteId: e.target.value })}
            >
              <option value="">{t("settingsAllWebsites")}</option>
              {websites.map((website) => (
                <option key={website.id} value={website.id}>
                  {website.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="support-endpoint-events">
            <legend>{t("settingsPostWhen")}</legend>
            {events.map((event) => (
              <label key={event.type} className="support-check">
                <input
                  type="checkbox"
                  checked={form.events.includes(event.type)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      events: e.target.checked ? [...form.events, event.type] : form.events.filter((type) => type !== event.type),
                    })
                  }
                />
                <span>
                  <strong>{event.label}</strong> <span className="support-muted">{event.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="support-check">
            <input
              type="checkbox"
              checked={form.includePreview}
              onChange={(e) => setForm({ ...form, includePreview: e.target.checked })}
            />
            <span>{rich(t("settingsIncludePreview"), { muted: (words) => <span className="support-muted">{words}</span> })}</span>
          </label>
          {problem?.error ? (
            <p role="alert" className="support-error">
              {problem.error}
            </p>
          ) : null}
          <div className="support-btn-row">
            <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
              {busy ? t("settingsSavingShort") : editing ? tc("save") : t(copy.submitKey)}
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
      ) : (
        <div className="support-btn-row">
          <button
            type="button"
            className="shell-btn"
            onClick={() => {
              setProblem(null);
              setForm(emptyForm(kind));
            }}
          >
            {t(copy.addKey)}
          </button>
        </div>
      )}
    </Card>
  );
}
