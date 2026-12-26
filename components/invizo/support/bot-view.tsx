"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { FlowsTab, type FlowsData } from "@/components/invizo/support/flows/flows-tab";
import { BotActionsTab } from "@/components/invizo/support/bot-actions-tab";
import { Card, PageHeader, PageTabs, StatusChip, tabPanelProps } from "@/components/invizo/support/layout";
import { useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import { relativeText } from "@/components/invizo/support/bot-text";
import { useLocale, useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { websitePath } from "@/lib/support/permissions";

type SourceRow = {
  id: string;
  kind: "ARTICLES" | "TEXT" | "URL";
  title: string;
  url: string | null;
  status: "PENDING" | "READY" | "FAILED";
  error: string | null;
  passageCount: number;
  lastReadAt: string | null;
  shared: boolean;
  owned: boolean;
  ownerName: string;
  off: boolean;
};
type BotData = {
  enabled: boolean;
  name: string;
  greeting: string;
  tone: string;
  topics: string[];
  sensitiveTopics: string[];
  answerMode: "assist" | "ai_first";
  minConfidence: number;
  accentColor: string | null;
  modelConsent: boolean;
  testPassed: boolean;
};
type InsightsData = {
  days: number;
  started: number;
  deflected: number;
  deflectionRate: number | null;
  handedOff: number;
  helpful: number;
  notHelpful: number;
  unanswered: { id: string; sample: string; count: number; lastAt: string }[];
};
type TestResult =
  | { outcome: "ANSWERED"; answer: string; sources: { heading: string; link: string | null }[]; confidence: number }
  | {
      outcome: "REFUSED" | "ROUTED";
      reason: string;
      passages: { id: string; heading: string; body: string; rank: number }[];
      confidence: number | null;
      reply?: string;
    };

const REASON_KEYS = {
  no_passages: "botReasonNoPassages",
  unsupported: "botReasonUnsupported",
  low_confidence: "botReasonLowConfidence",
  needs_person: "botReasonNeedsPerson",
  model_error: "botReasonModelError",
  unsafe: "botReasonUnsafe",
  person_request: "botReasonPersonRequest",
  privacy: "botReasonPrivacy",
  sensitive_topic: "botReasonSensitiveTopic",
  negative_sentiment: "botReasonNegativeSentiment",
  rate_limited: "botReasonRateLimited",
  disabled: "botReasonDisabled",
  conversation: "botReasonConversation",
} as const;
const KIND_KEYS = { ARTICLES: "botKindArticles", TEXT: "botKindText", URL: "botKindUrl" } as const;
const TABS = ["sources", "profile", "actions", "test", "insights", "flows"] as const;
type Tab = (typeof TABS)[number];
const JSON_HEADERS = { "Content-Type": "application/json" };

export function BotView({
  websiteId,
  websiteName,
  readySources,
  canEnable,
  bot,
  sources,
  insights,
  flows,
  canEditBot,
  canEditSources,
}: {
  flows: FlowsData;
  canEditBot: boolean;
  canEditSources: boolean;
  websiteId: number;
  websiteName: string;
  readySources: number;
  canEnable: boolean;
  bot: BotData;
  sources: SourceRow[];
  insights: InsightsData;
}) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const asked = useSearchParams().get("tab");
  const [tab, setTab] = useState<Tab>(TABS.find((id) => id === asked) ?? "sources");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(url: string, init: RequestInit) {
    setError(null);
    setBusy(true);
    const response = await fetch(url, init).catch(() => null);
    setBusy(false);
    if (!response) {
      setError(t("botErrUnreachable"));
      return null;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(data.error ?? data.message ?? t("botErrFailed"));
      return null;
    }
    router.refresh();
    return data;
  }

  // Turning the bot off is never blocked; turning it on needs a ready source and a passed test.
  // A source can be read and still hold nothing, such as help articles before any is published.
  const empty = sources.some((s) => !s.off && s.status === "READY" && s.passageCount === 0);
  const blocked = bot.enabled
    ? null
    : readySources === 0
      ? empty
        ? t("botBlockedEmpty")
        : t("botBlockedAddSource")
      : !bot.testPassed
        ? t("botBlockedTest")
        : !canEnable
          ? t("botBlockedProfile")
          : null;
  const switchNote = !canEditBot ? t("botSwitchReadOnly") : bot.enabled ? t("botSwitchOn") : (blocked ?? t("botSwitchReady"));
  const labels: Record<Tab, string> = {
    sources: t("botTabSources", { count: sources.length }),
    profile: t("botTabProfile"),
    actions: t("botTabActions"),
    test: t("botTabTest"),
    insights: t("botTabInsights"),
    flows: t("botTabFlows", { count: flows.flows.length }),
  };

  const needsTest = canEditBot && !bot.enabled && readySources > 0 && !bot.testPassed;

  return (
    <div className="support-page">
      <PageHeader
        title={t("botTitle")}
        sub={t(bot.answerMode === "ai_first" ? "botIntroAiFirst" : "botIntroAssist", { websiteName })}
      />

      <section className="support-switch-bar" aria-label={t("botStatusLabel")}>
        <div>
          <p>{bot.enabled ? t("botIsOn") : t("botIsOff")}</p>
          <p id="bot-switch-note">{switchNote}</p>
        </div>
        {canEditBot ? (
          <span className="support-btn-row">
            {needsTest && tab !== "test" ? (
              <button type="button" className="shell-btn" data-variant="primary" onClick={() => setTab("test")}>
                {t("botAskTest")}
              </button>
            ) : null}
            <button
              type="button"
              className="shell-btn"
              data-variant={bot.enabled || blocked ? undefined : "primary"}
              aria-describedby="bot-switch-note"
              disabled={busy || Boolean(blocked)}
              onClick={() =>
                call("/api/support/bot/enable", {
                  method: "PUT",
                  headers: JSON_HEADERS,
                  body: JSON.stringify({ websiteId, enabled: !bot.enabled }),
                })
              }
            >
              {bot.enabled ? t("botTurnOff") : t("botTurnOn")}
            </button>
          </span>
        ) : null}
      </section>

      <PageTabs
        label={t("botViewsLabel")}
        name="bot"
        items={TABS.map((id) => ({ id, label: labels[id] }))}
        value={tab}
        onChange={(next) => {
          setError(null);
          setTab(next);
        }}
      />
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}

      <div {...tabPanelProps("bot", tab)} className="support-tab-panel">
        {tab === "sources" ? (
          <SourcesTab websiteId={websiteId} sources={sources} busy={busy} call={call} canEdit={canEditSources} />
        ) : tab === "profile" ? (
          <ProfileTab websiteId={websiteId} bot={bot} busy={busy} call={call} canEdit={canEditBot} />
        ) : tab === "actions" ? (
          <BotActionsTab websiteId={websiteId} canEdit={canEditBot} />
        ) : tab === "test" ? (
          <TestTab
            websiteId={websiteId}
            readySources={readySources}
            consent={bot.modelConsent}
            passed={bot.testPassed}
            onPassed={() => router.refresh()}
          />
        ) : tab === "insights" ? (
          <InsightsTab websiteId={websiteId} data={insights} busy={busy} call={call} />
        ) : null}
        {/* Kept mounted, so a half-edited flow survives a look at another tab. */}
        <div hidden={tab !== "flows"}>
          <FlowsTab websiteId={websiteId} data={flows} canEdit={canEditBot} />
        </div>
      </div>
    </div>
  );
}

type Call = (url: string, init: RequestInit) => Promise<Record<string, unknown> | null>;

function SourcesTab({
  websiteId,
  sources,
  busy,
  call,
  canEdit,
}: {
  websiteId: number;
  sources: SourceRow[];
  busy: boolean;
  call: Call;
  canEdit: boolean;
}) {
  const t = useT("supportAdmin");
  const locale = useLocale();
  const [mode, setMode] = useState<"text" | "url" | "file">("text");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [url, setUrl] = useState("");
  const patch = (id: string, body: Record<string, unknown>) =>
    call(`/api/support/bot/sources/${id}`, {
      method: "PATCH",
      headers: JSON_HEADERS,
      body: JSON.stringify({ websiteId, ...body }),
    });

  async function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let result: Record<string, unknown> | null;
    if (mode === "file") {
      const file = new FormData(event.currentTarget).get("file");
      if (!(file instanceof File) || !file.name) return;
      const body = new FormData();
      body.set("websiteId", String(websiteId));
      body.set("file", file);
      result = await call("/api/support/bot/sources", { method: "POST", body });
    } else {
      const payload = mode === "text" ? { websiteId, kind: "TEXT", title, content } : { websiteId, kind: "URL", url, title };
      result = await call("/api/support/bot/sources", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(payload) });
    }
    if (result) {
      setTitle("");
      setContent("");
      setUrl("");
    }
  }

  return (
    <fieldset disabled={!canEdit} className="support-fieldset">
      {canEdit ? null : (
        <p role="note" className="support-readonly">
          {t("botReadOnlySources")}
        </p>
      )}
      <Card
        title={t("botSourcesTitle")}
        actions={
          sources.length ? (
            <span className="support-muted support-nowrap">
              {t("botReadyCount", { ready: sources.filter((s) => s.status === "READY").length, total: sources.length })}
            </span>
          ) : null
        }
      >
        {sources.length === 0 ? (
          <p className="support-muted">{t("botNoSources")}</p>
        ) : (
          <ul className="support-rows" data-flat>
            {sources.map((source) => (
              <li key={source.id}>
                <span className="support-rows-main">
                  <span className="support-rows-title">
                    {source.title}{" "}
                    <StatusChip tone={source.status === "READY" ? "ok" : source.status === "FAILED" ? "danger" : "off"}>
                      {source.status === "READY"
                        ? t("botStatusReady")
                        : source.status === "FAILED"
                          ? t("botStatusFailed")
                          : t("botStatusQueued")}
                    </StatusChip>
                  </span>
                  <span className="support-muted">
                    {[
                      t(KIND_KEYS[source.kind]),
                      t("botPassages", { count: source.passageCount }),
                      source.lastReadAt ? t("botMetaRead", { when: relativeText(locale, new Date(source.lastReadAt)) }) : null,
                      !source.owned
                        ? t("botMetaSharedBy", { name: source.ownerName })
                        : source.shared
                          ? t("botMetaSharedWith")
                          : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {source.error ? <span className="support-field-error">{source.error}</span> : null}
                </span>
                <span className="support-btn-row">
                  {source.owned ? (
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={busy}
                      aria-label={t(source.shared ? "botAriaStopSharing" : "botAriaShare", { title: source.title })}
                      onClick={() => patch(source.id, { shared: !source.shared })}
                    >
                      {source.shared ? t("botStopSharing") : t("botShare")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={busy}
                      aria-label={t(source.off ? "botAriaTurnOn" : "botAriaTurnOff", { title: source.title })}
                      onClick={() => patch(source.id, { off: !source.off })}
                    >
                      {source.off ? t("botTurnOn") : t("botTurnOff")}
                    </button>
                  )}
                  {source.owned && source.kind === "URL" ? (
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={busy}
                      aria-label={t("botAriaReread", { title: source.title })}
                      onClick={() => call(`/api/support/bot/sources/${source.id}?websiteId=${websiteId}`, { method: "POST" })}
                    >
                      {t("botReread")}
                    </button>
                  ) : null}
                  {source.owned && source.kind !== "ARTICLES" ? (
                    <button
                      type="button"
                      className="shell-btn"
                      disabled={busy}
                      aria-label={t("botAriaRemove", { title: source.title })}
                      onClick={() => call(`/api/support/bot/sources/${source.id}?websiteId=${websiteId}`, { method: "DELETE" })}
                    >
                      {t("botRemove")}
                    </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={t("botAddTitle")} sub={t("botAddSub")}>
        <form onSubmit={add} className="support-form">
          <div className="support-btn-row" role="group" aria-label={t("botKindGroup")}>
            {(["text", "url", "file"] as const).map((m) => (
              <button key={m} type="button" className="support-pill" aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m === "text" ? t("botModePaste") : m === "url" ? t("botKindUrl") : t("botModeUpload")}
              </button>
            ))}
          </div>
          {mode === "text" ? (
            <>
              <label className="support-field">
                {t("botFieldTitle")}
                <input
                  className="support-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  maxLength={120}
                />
              </label>
              <label className="support-field">
                {t("botFieldText")}
                <textarea
                  className="support-input"
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  required
                  rows={7}
                />
              </label>
            </>
          ) : mode === "url" ? (
            <>
              <label className="support-field">
                {t("botFieldAddress")}
                <input
                  className="support-input"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  required
                  placeholder="https://yourapp.com/docs/billing"
                />
              </label>
              <p className="support-muted">{t("botUrlNote")}</p>
            </>
          ) : (
            <label className="support-field">
              {t("botFileLabel")}
              <input type="file" name="file" accept=".txt,.md,.markdown,.pdf" required />
            </label>
          )}
          <div className="support-btn-row">
            <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
              {busy ? t("botAdding") : t("botAddSource")}
            </button>
          </div>
        </form>
      </Card>
    </fieldset>
  );
}

const MODES = [
  ["assist", "botModeAssistLabel", "botModeAssistHint"],
  ["ai_first", "botModeAiFirstLabel", "botModeAiFirstHint"],
] as const;

function ProfileTab({
  websiteId,
  bot,
  busy,
  call,
  canEdit,
}: {
  websiteId: number;
  bot: BotData;
  busy: boolean;
  call: Call;
  canEdit: boolean;
}) {
  const t = useT("supportAdmin");
  const initial = {
    answerMode: bot.answerMode,
    name: bot.name,
    greeting: bot.greeting,
    tone: bot.tone,
    topics: bot.topics.join(", "),
    sensitiveTopics: bot.sensitiveTopics.join(", "),
    minConfidence: bot.minConfidence,
    accentColor: bot.accentColor ?? "",
  };
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const dirty = canEdit && JSON.stringify(form) !== JSON.stringify(saved);
  useUnsavedChanges(dirty);
  const list = (text: string) =>
    text
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("/api/support/bot", {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        websiteId,
        answerMode: form.answerMode,
        name: form.name,
        greeting: form.greeting,
        tone: form.tone,
        topics: list(form.topics),
        sensitiveTopics: list(form.sensitiveTopics),
        minConfidence: Number(form.minConfidence),
        accentColor: form.accentColor.trim() || null,
      }),
    });
    if (ok) setSaved(form);
  }

  return (
    <form onSubmit={save} className="support-tab-panel">
      <Card title={t("botCardIntro")} canEdit={canEdit}>
        <div className="support-pair">
          <label className="support-field">
            {t("botFieldName")}
            <input
              className="support-input"
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={40}
              required
            />
          </label>
          <label className="support-field">
            {t("botFieldColour")}
            <span className="support-swatch-row">
              <span
                className="support-swatch"
                aria-hidden
                style={
                  /^#[0-9a-fA-F]{6}$/.test(form.accentColor) ? { background: form.accentColor, borderStyle: "solid" } : undefined
                }
              />
              <input
                className="support-input support-grow"
                value={form.accentColor}
                onChange={(e) => set({ accentColor: e.target.value })}
                placeholder="#4f46e5"
                pattern="#[0-9a-fA-F]{6}"
                aria-describedby="bot-color-hint"
              />
            </span>
            <span id="bot-color-hint" className="support-hint">
              {t("botColorHint")}
            </span>
          </label>
        </div>
        <label className="support-field">
          {t("botFieldGreeting")}
          <textarea
            className="support-input"
            value={form.greeting}
            onChange={(e) => set({ greeting: e.target.value })}
            maxLength={300}
            rows={2}
            required
          />
        </label>
        <label className="support-field">
          {t("botFieldTone")}
          <input
            className="support-input"
            value={form.tone}
            onChange={(e) => set({ tone: e.target.value })}
            maxLength={120}
            required
          />
        </label>
      </Card>

      <Card title={t("botCardHandles")} canEdit={canEdit}>
        <fieldset className="support-mode-choices">
          <legend className="sr-only">{t("botLegendHandles")}</legend>
          {MODES.map(([id, label, hint]) => (
            <label key={id} className="support-mode-choice">
              <input
                type="radio"
                name="answerMode"
                value={id}
                checked={form.answerMode === id}
                onChange={() => set({ answerMode: id })}
                aria-describedby={`mode-${id}`}
              />
              <span>
                <strong>{t(label)}</strong>
                <span id={`mode-${id}`} className="support-hint">
                  {t(hint)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </Card>

      <Card title={t("botCardHandover")} canEdit={canEdit}>
        <label className="support-field">
          {t("botFieldTopics")}
          <input
            className="support-input"
            value={form.topics}
            onChange={(e) => set({ topics: e.target.value })}
            placeholder={t("botTopicsPlaceholder")}
          />
          <span className="support-hint">
            {t(form.answerMode === "ai_first" ? "botTopicsHintAiFirst" : "botTopicsHintAssist")}
          </span>
        </label>
        <label className="support-field">
          {t(form.answerMode === "ai_first" ? "botSensitiveLabelAiFirst" : "botSensitiveLabelAssist")}
          <input
            className="support-input"
            value={form.sensitiveTopics}
            onChange={(e) => set({ sensitiveTopics: e.target.value })}
          />
          <span className="support-hint">
            {t(form.answerMode === "ai_first" ? "botSensitiveHintAiFirst" : "botSensitiveHintAssist")}
          </span>
        </label>
        <label className="support-field">
          {t("botConfidence", { percent: Math.round(form.minConfidence * 100) })}
          <input
            className="support-range"
            type="range"
            min={0.3}
            max={0.95}
            step={0.05}
            value={form.minConfidence}
            onChange={(e) => set({ minConfidence: Number(e.target.value) })}
          />
          <span className="support-hint">{t("botConfidenceHint")}</span>
        </label>
      </Card>

      <p className={bot.modelConsent ? "support-muted" : "support-error"}>
        {bot.modelConsent ? t("botConsentOn") : t("botConsentOff")}{" "}
        <Link href="/settings/support#ai" className="support-link">
          {t("botChangeSettings")}
        </Link>
      </p>
      {canEdit ? (
        <div className="support-savebar">
          {dirty ? (
            <span className="support-unsaved">{t("botUnsaved")}</span>
          ) : (
            <span className="support-muted">{t("botNoChanges")}</span>
          )}
          <button type="submit" className="shell-btn" data-variant="primary" disabled={busy || !dirty}>
            {t("botSaveProfile")}
          </button>
        </div>
      ) : null}
    </form>
  );
}

function TestTab({
  websiteId,
  readySources,
  consent,
  passed,
  onPassed,
}: {
  websiteId: number;
  readySources: number;
  consent: boolean;
  passed: boolean;
  onPassed: () => void;
}) {
  const t = useT("supportAdmin");
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  async function ask(event: React.FormEvent) {
    event.preventDefault();
    setAsking(true);
    setError(null);
    setResult(null);
    const response = await fetch("/api/support/bot/test", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ websiteId, question }),
    }).catch(() => null);
    setAsking(false);
    const data = await response?.json().catch(() => ({}));
    if (!response || !response.ok) return setError(data?.error ?? t("botErrUnreachable"));
    setResult(data);
    if (data.outcome === "ANSWERED") onPassed();
  }

  return (
    <>
      <Card
        title={t("botTestTitle")}
        sub={t("botTestSub")}
        actions={passed ? <StatusChip tone="ok">{t("botTestPassed")}</StatusChip> : undefined}
      >
        <form onSubmit={ask} className="support-form">
          <label className="support-field">
            {t("botQuestion")}
            <textarea
              className="support-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              rows={3}
              maxLength={1000}
              required
            />
          </label>
          <div className="support-btn-row">
            <button type="submit" className="shell-btn" data-variant="primary" disabled={asking || readySources === 0}>
              {asking ? t("botAsking") : t("botAsk")}
            </button>
            {readySources === 0 ? <span className="support-muted">{t("botAddSourceFirst")}</span> : null}
          </div>
          {consent ? null : (
            <p className="support-error">
              {t("botNoConsent")}{" "}
              <Link href="/settings/support#ai" className="support-link">
                {t("botChangeSettings")}
              </Link>
            </p>
          )}
          {error ? (
            <p role="alert" className="support-error">
              {error}
            </p>
          ) : null}
        </form>
      </Card>
      {result?.outcome === "ANSWERED" ? (
        <Card
          title={t("botAnswerTitle")}
          sub={t("botAnswerSub", {
            percent: Math.round(result.confidence * 100),
            sources: result.sources.map((s) => s.heading).join("; "),
          })}
        >
          <p className="support-answer">{result.answer}</p>
          <p className="support-muted">{t("botAnswerPassed")}</p>
        </Card>
      ) : result ? (
        <Card
          title={result.outcome === "ROUTED" ? t("botWouldRoute") : result.reply ? t("botWouldReply") : t("botWouldNot")}
          sub={result.reason in REASON_KEYS ? t(REASON_KEYS[result.reason as keyof typeof REASON_KEYS]) : result.reason}
        >
          {result.reply ? (
            <p className="support-answer" dir="auto">
              {result.reply}
            </p>
          ) : null}
          {result.passages.length ? (
            <dl className="support-passages">
              {result.passages.map((p) => (
                <div key={p.id}>
                  <dt>
                    {p.heading} <span className="support-hint">{t("botScore", { score: p.rank.toFixed(2) })}</span>
                  </dt>
                  <dd>
                    {p.body.slice(0, 160)}
                    {p.body.length > 160 ? "…" : ""}
                  </dd>
                </div>
              ))}
            </dl>
          ) : result.reason === "no_passages" ? (
            <p className="support-muted">{t("botNoPassageMatched")}</p>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}

function InsightsTab({ websiteId, data, busy, call }: { websiteId: number; data: InsightsData; busy: boolean; call: Call }) {
  const t = useT("supportAdmin");
  const locale = useLocale();
  const router = useRouter();
  const stats: [string, string][] = [
    [t("botStatConversations"), String(data.started)],
    [
      t("botStatSolved"),
      data.deflectionRate === null
        ? t("botNoData")
        : t("botSolvedValue", { percent: Math.round(data.deflectionRate * 100), count: data.deflected }),
    ],
    [t("botStatHandedOff"), String(data.handedOff)],
    [
      t("botStatRated"),
      data.helpful + data.notHelpful
        ? t("botRatedValue", { helpful: data.helpful, notHelpful: data.notHelpful })
        : t("botNoneYet"),
    ],
  ];

  async function draft(id: string) {
    const result = await call(`/api/support/bot/gaps/${id}/draft?websiteId=${websiteId}`, { method: "POST" });
    if (result?.id) router.push(`${websitePath(websiteId, "help")}/${result.id}`);
  }

  return (
    <>
      <dl className="support-figures">
        {stats.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Card title={t("botGapsTitle")} sub={t("botGapsSub", { days: data.days })}>
        {data.unanswered.length === 0 ? (
          <p className="support-muted">{t("botNothingUnanswered")}</p>
        ) : (
          <ul className="support-rows" data-flat>
            {data.unanswered.map((gap) => (
              <li key={gap.id}>
                <StatusChip tone="info">{t("botTimes", { count: gap.count })}</StatusChip>
                <span className="support-rows-main">
                  <span className="support-rows-title">{gap.sample}</span>
                  <span className="support-muted">{t("botLastAsked", { when: relativeText(locale, new Date(gap.lastAt)) })}</span>
                </span>
                <button
                  type="button"
                  className="shell-btn"
                  disabled={busy}
                  aria-label={t("botAriaDraft", { sample: gap.sample })}
                  onClick={() => draft(gap.id)}
                >
                  {t("botDraftArticle")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="support-muted">
          {rich(t("botDraftsOpen"), {
            link: (words) => (
              <Link href={websitePath(websiteId, "help")} className="support-link">
                {words}
              </Link>
            ),
          })}
        </p>
      </Card>
    </>
  );
}
