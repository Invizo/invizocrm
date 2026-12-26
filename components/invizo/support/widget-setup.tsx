"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import type { Translate } from "@/lib/i18n/translate";
import type { supportAdmin } from "@/messages/en/supportAdmin";
import { Card, PageHeader, SectionNav } from "@/components/invizo/support/layout";
import { useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import { contrastRatio } from "@/lib/invizo/contrast";
import { UNREVIEWED_LANGUAGES } from "@/lib/i18n/locales";
import { LANGUAGE_NAMES, TAB_LABELS, WIDGET_LANGUAGES, type WidgetLanguage } from "@/lib/support/widget-strings";
import { websitePath } from "@/lib/support/permissions";
import { domainsError, parseDomains } from "@/lib/support/widget-domains";
import type { PublicTeam } from "@/lib/support/widget-team";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { chatAccent } from "@/lib/support/widget-accent";
import { WidgetPreview } from "./widget-preview";
import { askFirst } from "@/components/invizo/ui/confirm";

type Field = { key: string; label: string; required: boolean };
type Platform = "html" | "wordpress" | "react";
type Launcher = "bubble" | "tab" | "hidden";
type OfflineMode = "form" | "bot" | "hide";
type Widget = {
  key: string;
  allowedDomains: string[];
  prechatFields: Field[];
  autoMessages: { greeting?: string; away?: string; handoff?: string };
  quickReplies: { keyword: string; reply: string }[];
  autoCloseDays: number | null;
  botFirst: boolean;
  platform: string;
  accentColor: string | null;
  loaded: { at: string; on: string } | null;
  refused: { at: string; on: string } | null;
  launcher: string;
  side: string;
  languages: string[];
  offlineMode: string;
  greetingSeconds: number | null;
  pathRules: string[];
  secureMode: boolean;
  requireIdentity: boolean;
  headerTitle: string | null;
  showTeam: boolean;
  headerPattern: boolean;
  askDetails: boolean;
  privacyText: string | null;
  privacyUrl: string | null;
  hasSecret: boolean;
};
type Check = {
  ok: boolean;
  host: string | null;
  script: boolean;
  keyMatch: boolean;
  hostAllowed: boolean;
  identity: string;
  message: string;
  addDomain: string | null;
};
type Props = {
  /** Address of this CRM, where the chat script comes from. */
  origin: string;
  websiteId: number;
  websiteName: string;
  canEdit: boolean;
  otherWebsites: { id: number; name: string }[];
  widget: Widget;
  look: { botName: string; botGreeting: string; accent: string };
  /** Working days from Settings, already worded, and whether it is inside them now. */
  hours: { summary: string; open: boolean };
  /** For the preview: the usual first reply in minutes, and who the header shows once people are turned on. */
  preview: { replyMinutes: number; team: PublicTeam };
  checklist: { steps: { id: string; label: string; done: boolean; href: string }[]; done: number; canGoLive: boolean };
};
type Form = {
  platform: Platform;
  domains: string;
  fields: Field[];
  msgs: Widget["autoMessages"];
  replies: Widget["quickReplies"];
  autoClose: string;
  botFirst: boolean;
  accent: string | null;
  launcher: Launcher;
  side: "left" | "right";
  languages: WidgetLanguage[];
  offlineMode: OfflineMode;
  greetOn: boolean;
  greetSeconds: string;
  pathMode: "all" | "paths";
  paths: string;
  secure: boolean;
  required: boolean;
  headerTitle: string;
  showTeam: boolean;
  headerPattern: boolean;
  askDetails: boolean;
  privacyText: string;
  privacyUrl: string;
};

type T = Translate<typeof supportAdmin>;
type Key = Parameters<T>[0];
const PLATFORMS: { id: Platform; title: Key; who: Key; note: Key }[] = [
  { id: "html", title: "widgetPlatformHtml", who: "widgetPlatformHtmlWho", note: "widgetNoteHtml" },
  { id: "wordpress", title: "widgetPlatformWordpress", who: "widgetPlatformWordpressWho", note: "widgetNoteWordpress" },
  { id: "react", title: "widgetPlatformReact", who: "widgetPlatformReactWho", note: "widgetNoteReact" },
];
const SECTIONS: { id: string; label: Key }[] = [
  { id: "install", label: "widgetSecInstall" },
  { id: "domains", label: "widgetSecDomains" },
  { id: "identity", label: "widgetSecIdentity" },
  { id: "look", label: "widgetSecLook" },
  { id: "hours", label: "widgetSecHours" },
  { id: "paths", label: "widgetSecPaths" },
  { id: "prechat", label: "widgetSecPrechat" },
  { id: "messages", label: "widgetSecMessages" },
];
const STEP_LABELS: Record<string, Key> = {
  sources: "widgetStepSources",
  profile: "widgetStepProfile",
  test: "widgetStepTest",
  widget: "widgetStepWidget",
  script: "widgetStepScript",
  live: "widgetStepLive",
};
// Lets the host page call InvizoSupport before the script file has loaded.
const STUB = "window.InvizoSupport=window.InvizoSupport||function(){(InvizoSupport.q=InvizoSupport.q||[]).push(arguments)};";
// The installation check and the domain rules answer in English from lib/; known sentences are shown in the interface language.
const CHECK_TEXT: Record<string, Key> = {
  "That is not a valid page address.": "widgetCkInvalid",
  "Only http and https pages can be checked.": "widgetCkProtocol",
  "Addresses with a username or password cannot be checked.": "widgetCkCredentials",
  "Private and local addresses cannot be checked. Use the public address of the page.": "widgetCkPrivate",
  "The page took longer than 5 seconds to answer.": "widgetCkTimeout",
  "The page could not be reached.": "widgetCkUnreachable",
  "The page redirected too many times.": "widgetCkRedirects",
  "The chat script was not found on this page. If it is added by JavaScript after load, this check cannot see it.":
    "widgetCkNoScript",
  "The script is on the page but its key is not this website's key. Copy the snippet again.": "widgetCkWrongKey",
  "The script was found, the key matches and the domain is allowed.": "widgetCkOk",
  "Not checked.": "widgetCkNotChecked",
  "No identify call on this page, so visitors are anonymous.": "widgetCkIdentNone",
  "An identify call was found; the user is filled in when the page runs.": "widgetCkIdentLater",
};
function checkText(t: T, text: string): string {
  const known = CHECK_TEXT[text];
  if (known) return t(known);
  let m = text.match(/^The page answered with status (\d+)\.$/);
  if (m) return t("widgetCkStatus", { status: m[1] });
  m = text.match(/^The script and key are right, but (.+) is not under Allowed domains, so the chat will not appear\.$/);
  if (m) return t("widgetCkNotAllowed", { host: m[1] });
  m = text.match(/^An identify call was found for user (.+)\.$/);
  if (m) return t("widgetCkIdentUser", { user: m[1] });
  return text;
}
function domainText(t: T, text: string | null): string | null {
  if (!text) return text;
  let m = text.match(/^Not a host name: (.+)\. Use a host like example\.com or \*\.example\.com\.$/);
  if (m) return t("widgetDomainBad", { hosts: m[1] });
  m = text.match(/^Allow at most (\d+) domains\.$/);
  return m ? t("widgetDomainMax", { count: m[1] }) : text;
}
const JSON_HEADERS = { "Content-Type": "application/json" };
const fieldKey = (f: Field) =>
  f.key ||
  f.label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30) ||
  "field";

function initialForm(widget: Widget): Form {
  return {
    platform: PLATFORMS.find((p) => p.id === widget.platform)?.id ?? "html",
    domains: widget.allowedDomains.join("\n"),
    fields: widget.prechatFields,
    msgs: widget.autoMessages,
    replies: widget.quickReplies,
    autoClose: widget.autoCloseDays ? String(widget.autoCloseDays) : "",
    botFirst: widget.botFirst,
    accent: widget.accentColor,
    launcher: widget.launcher as Launcher,
    side: widget.side === "left" ? "left" : "right",
    languages: widget.languages.filter((l): l is WidgetLanguage => (WIDGET_LANGUAGES as readonly string[]).includes(l)),
    offlineMode: widget.offlineMode as OfflineMode,
    greetOn: widget.greetingSeconds !== null,
    greetSeconds: String(widget.greetingSeconds ?? 20),
    pathMode: widget.pathRules.length ? "paths" : "all",
    paths: widget.pathRules.join("\n"),
    secure: widget.secureMode,
    required: widget.requireIdentity,
    headerTitle: widget.headerTitle ?? "",
    showTeam: widget.showTeam,
    headerPattern: widget.headerPattern,
    askDetails: widget.askDetails,
    privacyText: widget.privacyText ?? "",
    privacyUrl: widget.privacyUrl ?? "",
  };
}

/** What the server stores; comparing two of these is how the page knows something changed. */
function toPayload(form: Form) {
  return {
    allowedDomains: parseDomains(form.domains),
    prechatFields: form.fields.filter((f) => f.label.trim()).map((f) => ({ ...f, key: fieldKey(f) })),
    autoMessages: Object.fromEntries(Object.entries(form.msgs).filter(([, v]) => v?.trim())),
    quickReplies: form.replies.filter((r) => r.keyword.trim() && r.reply.trim()),
    autoCloseDays: form.autoClose ? Number(form.autoClose) : null,
    botFirst: form.botFirst,
    platform: form.platform,
    accentColor: form.accent,
    launcher: form.launcher,
    side: form.side,
    languages: form.languages,
    offlineMode: form.offlineMode,
    greetingSeconds: form.greetOn ? Number(form.greetSeconds) : null,
    pathRules:
      form.pathMode === "paths"
        ? form.paths
            .split(/\n+/)
            .map((p) => p.trim())
            .filter(Boolean)
        : [],
    secureMode: form.secure,
    requireIdentity: form.required,
    headerTitle: form.headerTitle.trim() || null,
    showTeam: form.showTeam,
    headerPattern: form.headerPattern,
    askDetails: form.askDetails,
    privacyText: form.privacyText.trim() || null,
    privacyUrl: form.privacyUrl.trim() || null,
  };
}

function Snippet({ text, name }: { text: string; name: string }) {
  const [copied, setCopied] = useState(false);
  const t = useT("common");
  return (
    <div className="support-form">
      <pre className="support-pre" data-wrap aria-label={name} tabIndex={0}>
        {text}
      </pre>
      <div>
        <button
          type="button"
          className="shell-btn"
          onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}
        >
          {copied ? t("copied") : t("copy")}
        </button>
      </div>
    </div>
  );
}

export function WidgetSetup({
  websiteId,
  websiteName,
  otherWebsites,
  widget,
  look,
  hours,
  preview,
  checklist,
  canEdit,
  origin,
}: Props) {
  const router = useRouter();
  const t = useT("supportAdmin");
  const format = useFormat();
  const [form, setForm] = useState(() => initialForm(widget));
  const [saved, setSaved] = useState(() => JSON.stringify(toPayload(initialForm(widget))));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [checkUrl, setCheckUrl] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [copyFrom, setCopyFrom] = useState("");
  const [typingDomains, setTypingDomains] = useState(false);
  const nameOf = (l: WidgetLanguage) =>
    UNREVIEWED_LANGUAGES.includes(l) ? t("widgetLanguageUnreviewed", { language: LANGUAGE_NAMES[l] }) : LANGUAGE_NAMES[l];
  const set = (patch: Partial<Form>) => setForm((current) => ({ ...current, ...patch }));

  const payload = toPayload(form);
  const dirty = canEdit && JSON.stringify(payload) !== saved;
  useUnsavedChanges(dirty);
  const domainError = domainsError(payload.allowedDomains);
  // Half-typed hosts are not complained about; Save stays blocked either way.
  const shownDomainError = typingDomains ? null : domainText(t, domainError);

  const hasSecret = widget.hasSecret || secret !== null;
  const shownAccent = form.accent ?? look.accent;
  const contrast = contrastRatio(shownAccent, "#ffffff");
  const greeting = form.msgs.greeting?.trim() || look.botGreeting;
  const platform = PLATFORMS.find((p) => p.id === form.platform) ?? PLATFORMS[0];
  const stepLabel = (step: { id: string; label: string }) => (STEP_LABELS[step.id] ? t(STEP_LABELS[step.id]) : step.label);
  const nextStep = checklist.steps.find((s) => !s.done)?.id;

  const scriptTag = `<script src="${origin}/support-widget.js" data-key="${widget.key}" defer></script>`;
  const identifyCall = form.secure
    ? `InvizoSupport("identify", {\n  userId: "u_1042",\n  email: "ada@example.com",\n  name: "Ada",\n  signature: "<HMAC from your server>"\n});`
    : `InvizoSupport("identify", { userId: "u_1042", email: "ada@example.com", name: "Ada" });`;
  const snippets: Record<Platform, string> = {
    html: scriptTag,
    wordpress: `<?php
add_action( 'wp_footer', function () {
  echo '${scriptTag}';
} );`,
    react: `import { useEffect } from "react";

export function ChatWindow() {
  useEffect(() => {
    if (document.querySelector('script[data-key="${widget.key}"]')) return;
    const script = document.createElement("script");
    script.src = "${origin}/support-widget.js";
    script.dataset.key = "${widget.key}";
    document.body.append(script);
  }, []);
  return null;
}`,
  };

  async function post(url: string, body: unknown) {
    const res = await fetch(url, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    if (!res?.ok) {
      setNote({ tone: "error", text: data?.error ?? t("widgetFailed") });
      return null;
    }
    router.refresh();
    return data as Record<string, unknown>;
  }

  async function save() {
    setSaving(true);
    setSaveError(null);
    setNote(null);
    const res = await fetch("/api/support/widget", {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({ websiteId, ...payload }),
    }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    setSaving(false);
    // A failed save leaves every field as typed.
    if (!res?.ok) return setSaveError(data?.error ?? (res ? t("widgetSaveFailed") : t("widgetNoServer")));
    setSaved(JSON.stringify(payload));
    setNote({ tone: "ok", text: t("widgetSaved") });
    router.refresh();
  }

  async function rotateKey() {
    if (!(await askFirst(t("widgetRotateConfirm"), t("widgetRotateKey")))) return;
    if (await post("/api/support/widget/rotate", { websiteId })) setNote({ tone: "ok", text: t("widgetKeyRotated") });
  }

  async function newSecret() {
    if (hasSecret && !(await askFirst(t("widgetSecretConfirm"), t("widgetRotateSecret")))) return;
    const data = await post("/api/support/widget/secret", { websiteId });
    if (typeof data?.secret === "string") {
      setSecret(data.secret);
      setNote({ tone: "ok", text: t("widgetSecretCreated") });
    }
  }

  async function copySettings() {
    if (!(await askFirst(t("widgetCopyConfirm"), undefined, "plain"))) return;
    // The copied values only arrive with a fresh load, so the form is rebuilt from the server.
    if (await post("/api/support/widget/copy", { websiteId, fromWebsiteId: Number(copyFrom) })) window.location.reload();
  }

  async function runCheck() {
    setChecking(true);
    setCheck(null);
    const res = await fetch("/api/support/widget/check", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ websiteId, url: checkUrl }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setChecking(false);
    router.refresh();
    setCheck(
      res?.ok && data
        ? (data as Check)
        : {
            ok: false,
            host: null,
            script: false,
            keyMatch: false,
            hostAllowed: false,
            identity: t("widgetCkNotChecked"),
            addDomain: null,
            message: data?.error ?? t("widgetCkFailed"),
          },
    );
  }

  const setField = (index: number, patch: Partial<Field>) =>
    set({ fields: form.fields.map((f, i) => (i === index ? { ...f, ...patch } : f)) });
  const setReply = (index: number, patch: Partial<Form["replies"][number]>) =>
    set({ replies: form.replies.map((r, i) => (i === index ? { ...r, ...patch } : r)) });

  return (
    <div className="support-page">
      <PageHeader
        title={t("widgetTitle")}
        sub={t("widgetSub", { name: websiteName })}
        canEdit={canEdit}
        save={{
          dirty,
          busy: saving,
          error: saveError ?? (dirty && shownDomainError ? t("widgetFixDomains") : null),
          invalid: Boolean(domainError),
          onSave: () => void save(),
        }}
      />
      {note ? (
        <p
          role={note.tone === "error" ? "alert" : "status"}
          className={note.tone === "error" ? "support-error" : "support-muted"}
        >
          {note.text}
        </p>
      ) : null}

      <Card
        title={t("widgetGoingLive")}
        actions={
          <span className="support-muted support-nowrap">
            {t("widgetProgress", { done: checklist.done, total: checklist.steps.length })}
          </span>
        }
      >
        <ul className="support-setup" data-columns>
          {checklist.steps.map((step) => (
            <li key={step.id} data-done={step.done} data-next={step.id === nextStep || undefined}>
              <span className="support-setup-mark" aria-hidden>
                {step.done ? (
                  <svg viewBox="0 0 16 16" width="12" height="12">
                    <path
                      d="M3 8.5l3.2 3L13 4.8"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : null}
              </span>
              <div>
                <h3>{stepLabel(step)}</h3>
                <p>{step.done ? t("widgetStepDone") : step.id === nextStep ? t("widgetStepNext") : t("widgetStepTodo")}</p>
              </div>
              <Link
                href={step.href}
                className={
                  canEdit && step.id === nextStep ? "shell-btn support-setup-action" : "support-link support-setup-action"
                }
                data-variant={canEdit && step.id === nextStep ? "primary" : undefined}
                aria-label={t("widgetStepAria", {
                  action: canEdit && step.id === nextStep ? t("widgetDoStep") : t("widgetOpen"),
                  label: stepLabel(step),
                })}
              >
                {canEdit && step.id === nextStep ? t("widgetDoStep") : t("widgetOpen")}
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      <SectionNav items={SECTIONS.map((s) => ({ id: s.id, label: t(s.label) }))}>
        <Card id="install" title={t("widgetSecInstall")} sub={t("widgetInstallSub")}>
          <div role="radiogroup" aria-label={t("widgetWhereRun")} className="support-choices support-radios">
            {PLATFORMS.map((p) => (
              <label key={p.id} className="support-choice">
                <input
                  type="radio"
                  name="widget-platform"
                  value={p.id}
                  aria-label={t(p.title)}
                  className="sr-only"
                  checked={form.platform === p.id}
                  onChange={() => set({ platform: p.id })}
                />
                <strong>{t(p.title)}</strong>
                <span>{t(p.who)}</span>
              </label>
            ))}
          </div>
          <Snippet text={snippets[form.platform]} name={t("widgetSnippetName", { platform: t(platform.title) })} />
          <p className="support-muted">{t(platform.note)}</p>

          <div className="support-block">
            <h3 className="support-add-heading">{t("widgetCheckTitle")}</h3>
            <p>
              {widget.loaded
                ? t("widgetLoadedOn", { address: widget.loaded.on, when: format.dateTime(widget.loaded.at) })
                : t("widgetNeverLoaded")}
            </p>
            {widget.refused ? (
              <p className="support-error">
                {t("widgetRefusedOn", { address: widget.refused.on, when: format.dateTime(widget.refused.at) })}
              </p>
            ) : null}
            <p className="support-muted">{t("widgetCheckHelp")}</p>
            <div className="support-line">
              <label className="support-field support-grow">
                {t("widgetPageAddress")}
                <input
                  className="support-input"
                  value={checkUrl}
                  disabled={!canEdit}
                  onChange={(e) => setCheckUrl(e.target.value)}
                  placeholder="https://www.example.com/homes"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && checkUrl.trim()) void runCheck();
                  }}
                />
              </label>
              <button
                type="button"
                className="shell-btn"
                disabled={!canEdit || checking || !checkUrl.trim()}
                onClick={() => void runCheck()}
              >
                {checking ? t("widgetChecking") : t("widgetCheckTitle")}
              </button>
            </div>
            {check ? (
              <div role="status" className="support-readonly support-form">
                <strong>{checkText(t, check.message)}</strong>
                {check.host ? (
                  <ul className="support-checks">
                    <li data-ok={check.script}>{check.script ? t("widgetCkScriptFound") : t("widgetCkScriptMissing")}</li>
                    <li data-ok={check.keyMatch}>{check.keyMatch ? t("widgetCkKeyMatch") : t("widgetCkKeyNoMatch")}</li>
                    <li data-ok={check.hostAllowed}>
                      {check.hostAllowed
                        ? t("widgetCkHostAllowed", { host: check.host })
                        : t("widgetCkHostBlocked", { host: check.host })}
                    </li>
                    <li>{checkText(t, check.identity)}</li>
                  </ul>
                ) : null}
                {check.addDomain ? (
                  <div>
                    <button
                      type="button"
                      className="shell-btn"
                      onClick={() => {
                        set({ domains: [form.domains.trim(), check.addDomain].filter(Boolean).join("\n") });
                        setCheck(null);
                        setNote({ tone: "ok", text: t("widgetDomainAdded", { domain: check.addDomain ?? "" }) });
                      }}
                    >
                      {t("widgetAddDomain", { domain: check.addDomain })}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="support-block">
            <h3 className="support-add-heading">{t("widgetKeyTitle")}</h3>
            <div className="support-btn-row">
              <button type="button" className="shell-btn" disabled={!canEdit} onClick={() => void rotateKey()}>
                {t("widgetRotateKey")}
              </button>
            </div>
          </div>
        </Card>

        <Card id="domains" title={t("widgetSecDomains")} sub={t("widgetDomainsSub")} canEdit={canEdit}>
          <label className="support-field">
            {t("widgetAllowedDomains")}
            <textarea
              className="support-input"
              value={form.domains}
              rows={3}
              placeholder={t("widgetPhDomains")}
              aria-invalid={Boolean(shownDomainError)}
              aria-describedby={shownDomainError ? "domains-error" : undefined}
              onFocus={() => setTypingDomains(true)}
              onChange={(e) => set({ domains: e.target.value })}
              // Leaving the field shows what will be saved: one host per line.
              onBlur={() => {
                setTypingDomains(false);
                set({ domains: payload.allowedDomains.join("\n") });
              }}
            />
            {shownDomainError ? (
              <span id="domains-error" role="alert" className="support-field-error">
                {shownDomainError}
              </span>
            ) : null}
            <span className="support-hint">{t("widgetDomainsHint")}</span>
          </label>
        </Card>

        <Card id="identity" title={t("widgetSecIdentity")} sub={t("widgetIdentitySub")} canEdit={canEdit}>
          <label className="support-check">
            <input type="checkbox" checked={form.secure} onChange={(e) => set({ secure: e.target.checked })} />
            {t("widgetSecure")}
          </label>
          <p className="support-muted">{t("widgetSecureHelp")}</p>
          {form.secure && !hasSecret ? (
            <p role="note" className="support-readonly">
              {t("widgetSecureNeedsSecret")}
            </p>
          ) : null}
          <Snippet
            text={`${STUB}\n${identifyCall}\n\n// ${t("widgetSignOutComment")}\nInvizoSupport("logout");`}
            name={t("widgetIdentifyCall")}
          />
          {form.secure ? (
            <Snippet
              text={`// On your server only. Never send the secret to the browser.\nconst signature = crypto.createHmac("sha256", process.env.INVIZO_IDENTITY_SECRET).update(String(user.id)).digest("hex");`}
              name={t("widgetSignatureExample")}
            />
          ) : null}
          <div className="support-block">
            <h3 className="support-add-heading">{t("widgetSecretTitle")}</h3>
            <div className="support-btn-row">
              <button type="button" className="shell-btn" onClick={() => void newSecret()}>
                {hasSecret ? t("widgetRotateSecret") : t("widgetCreateSecret")}
              </button>
              <span className="support-muted">{hasSecret ? t("widgetSecretSaved") : t("widgetSecretNone")}</span>
            </div>
            {secret ? (
              <div className="support-readonly support-form">
                <strong>{t("widgetSecretOnce")}</strong>
                <Snippet text={secret} name={t("widgetSecretTitle")} />
              </div>
            ) : null}
          </div>
          <label className="support-check">
            <input type="checkbox" checked={form.required} onChange={(e) => set({ required: e.target.checked })} />
            {t("widgetRequireIdentity")}
          </label>
          <div className="support-block">
            <h3 className="support-add-heading">{t("widgetAttrsTitle")}</h3>
            <p className="support-muted">{t("widgetAttrsHelp")}</p>
          </div>
        </Card>

        <Card id="look" title={t("widgetSecLook")} sub={t("widgetLookSub")} canEdit={canEdit}>
          <div className="support-look">
            <div className="support-form">
              <label className="support-field">
                {t("widgetAccent")}
                <span className="support-btn-row">
                  <input
                    type="color"
                    className="support-input support-color"
                    value={shownAccent}
                    onChange={(e) => set({ accent: e.target.value })}
                  />
                  <code>{shownAccent}</code>
                  {form.accent ? (
                    <button type="button" className="shell-btn" onClick={() => set({ accent: null })}>
                      {t("widgetUseBotColor")}
                    </button>
                  ) : null}
                </span>
              </label>
              {contrast < 4.5 ? (
                <p role="alert" className="support-readonly">
                  {t("widgetContrast", { ratio: contrast.toFixed(1) })}
                </p>
              ) : null}
              <label className="support-field">
                {t("widgetHeaderTitle")}
                <input
                  className="support-input"
                  value={form.headerTitle}
                  maxLength={60}
                  placeholder={t("widgetHeaderPlaceholder")}
                  onChange={(e) => set({ headerTitle: e.target.value })}
                />
              </label>
              <label className="support-check">
                <input type="checkbox" checked={form.showTeam} onChange={(e) => set({ showTeam: e.target.checked })} />
                {t("widgetShowTeam")}
              </label>
              <p className="support-muted">{t("widgetTeamHelp")}</p>
              <label className="support-check">
                <input type="checkbox" checked={form.headerPattern} onChange={(e) => set({ headerPattern: e.target.checked })} />
                {t("widgetPattern")}
              </label>
              <label className="support-field">
                {t("widgetLauncher")}
                <select
                  className="shell-select"
                  value={form.launcher}
                  onChange={(e) => set({ launcher: e.target.value as Launcher })}
                >
                  <option value="bubble">{t("widgetLauncherBubble")}</option>
                  <option value="tab">{t("widgetLauncherTab")}</option>
                  <option value="hidden">{t("widgetLauncherHidden")}</option>
                </select>
              </label>
              {form.launcher === "hidden" ? (
                <p className="support-muted">{rich(t("widgetLauncherOwn"), { code: (words) => <code>{words}</code> })}</p>
              ) : null}
              <label className="support-field">
                {t("widgetSide")}
                <select
                  className="shell-select"
                  value={form.side}
                  onChange={(e) => set({ side: e.target.value as "left" | "right" })}
                >
                  <option value="right">{t("widgetSideRight")}</option>
                  <option value="left">{t("widgetSideLeft")}</option>
                </select>
              </label>
              <fieldset>
                <legend className="support-field">{t("widgetLanguagesOffered")}</legend>
                <div className="support-btn-row">
                  {WIDGET_LANGUAGES.map((l) => (
                    <label key={l} className="support-check support-check-box">
                      <input
                        type="checkbox"
                        checked={form.languages.includes(l)}
                        disabled={form.languages.length === 1 && form.languages[0] === l}
                        onChange={(e) =>
                          set({ languages: e.target.checked ? [...form.languages, l] : form.languages.filter((x) => x !== l) })
                        }
                      />
                      {nameOf(l)}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="support-field">
                {t("widgetDefaultLanguage")}
                <select
                  className="shell-select"
                  value={form.languages[0]}
                  onChange={(e) =>
                    set({ languages: [e.target.value as WidgetLanguage, ...form.languages.filter((l) => l !== e.target.value)] })
                  }
                >
                  {form.languages.map((l) => (
                    <option key={l} value={l}>
                      {nameOf(l)}
                    </option>
                  ))}
                </select>
                <span className="support-hint">{t("widgetLanguageHint")}</span>
              </label>
              <label className="support-field">
                {t("widgetGreeting")}
                <input
                  className="support-input"
                  value={form.msgs.greeting ?? ""}
                  onChange={(e) => set({ msgs: { ...form.msgs, greeting: e.target.value } })}
                  maxLength={300}
                  placeholder={look.botGreeting}
                />
                <span className="support-hint">
                  {rich(t("widgetGreetingHint"), {
                    link: (words) => (
                      <Link href={websitePath(websiteId, "bot")} className="support-link">
                        {words}
                      </Link>
                    ),
                  })}
                </span>
              </label>
            </div>
            <div className="support-preview" data-side={form.side}>
              <WidgetPreview
                accent={shownAccent}
                title={form.headerTitle.trim() || look.botName}
                greeting={greeting}
                lang={form.languages[0]}
                patterned={form.headerPattern}
                replyMinutes={preview.replyMinutes}
                team={{ ...preview.team, faces: form.showTeam ? preview.team.faces : [] }}
              />
              {form.launcher === "hidden" ? (
                <span className="support-preview-none">{t("widgetNoLauncher")}</span>
              ) : (
                <span
                  role="img"
                  aria-label={t(
                    form.launcher === "tab"
                      ? form.side === "left"
                        ? "widgetLauncherAriaTabLeft"
                        : "widgetLauncherAriaTabRight"
                      : form.side === "left"
                        ? "widgetLauncherAriaRoundLeft"
                        : "widgetLauncherAriaRoundRight",
                  )}
                  className="support-preview-launcher"
                  data-kind={form.launcher}
                  style={{ background: shownAccent, color: chatAccent(shownAccent).onAccent }}
                >
                  {form.launcher === "tab" ? TAB_LABELS[form.languages[0]] : "?"}
                </span>
              )}
              <p className="support-hint">{t("widgetPreviewHint")}</p>
            </div>
          </div>
        </Card>

        <Card id="hours" title={t("widgetSecHours")} sub={hours.summary} canEdit={canEdit}>
          <p className="support-muted">
            {hours.open ? t("widgetHoursInside") : t("widgetHoursOutside")}{" "}
            {rich(t("widgetHoursEdit"), {
              link: (words) => (
                <Link href={`${websitePath(websiteId, "settings")}#hours`} className="support-link">
                  {words}
                </Link>
              ),
            })}
          </p>
          <label className="support-field">
            {t("widgetOutsideHours")}
            <select
              className="shell-select"
              value={form.offlineMode}
              onChange={(e) => set({ offlineMode: e.target.value as OfflineMode })}
            >
              <option value="form">{t("widgetOfflineForm")}</option>
              <option value="bot">{t("widgetOfflineBot")}</option>
              <option value="hide">{t("widgetOfflineHide")}</option>
            </select>
            <span className="support-hint">{t("widgetOfflineHint")}</span>
          </label>
          <div className="support-btn-row">
            <label className="support-check">
              <input type="checkbox" checked={form.greetOn} onChange={(e) => set({ greetOn: e.target.checked })} />
              {t("widgetGreetAfter")}
            </label>
            <input
              type="number"
              className="support-input support-short"
              aria-label={t("widgetGreetSecondsAria")}
              min={5}
              max={300}
              value={form.greetSeconds}
              disabled={!form.greetOn}
              onChange={(e) => set({ greetSeconds: e.target.value })}
            />
            <span className="support-muted">{t("widgetGreetSeconds")}</span>
          </div>
          <p className="support-muted">{t("widgetGreetHelp", { greeting })}</p>
        </Card>

        <Card id="paths" title={t("widgetSecPaths")} sub={t("widgetPathsSub")} canEdit={canEdit}>
          <label className="support-field">
            {t("widgetShowWidget")}
            <select
              className="shell-select"
              value={form.pathMode}
              onChange={(e) => set({ pathMode: e.target.value as "all" | "paths" })}
            >
              <option value="all">{t("widgetPathsAll")}</option>
              <option value="paths">{t("widgetPathsSome")}</option>
            </select>
          </label>
          {form.pathMode === "paths" ? (
            <label className="support-field">
              {t("widgetPaths")}
              <textarea
                className="support-input"
                rows={4}
                value={form.paths}
                onChange={(e) => set({ paths: e.target.value })}
                placeholder={t("widgetPhPaths")}
              />
              <span className="support-hint">{t("widgetPathsHint")}</span>
            </label>
          ) : null}
        </Card>

        <Card id="prechat" title={t("widgetSecPrechat")} sub={t("widgetPrechatSub")} canEdit={canEdit}>
          <label className="support-check">
            <input type="checkbox" checked={form.askDetails} onChange={(e) => set({ askDetails: e.target.checked })} />
            {t("widgetAskDetails")}
          </label>
          <p className="support-muted">{t("widgetAskDetailsHelp")}</p>
          <label className="support-field">
            {t("widgetPrivacyText")}
            <textarea
              className="support-input"
              rows={3}
              maxLength={600}
              value={form.privacyText}
              onChange={(e) => set({ privacyText: e.target.value })}
              placeholder={t("widgetPrivacyPlaceholder")}
            />
            <span className="support-hint">{t("widgetPrivacyHint")}</span>
          </label>
          <label className="support-field">
            {t("widgetPrivacyUrl")}
            <input
              type="url"
              className="support-input"
              maxLength={300}
              value={form.privacyUrl}
              onChange={(e) => set({ privacyUrl: e.target.value })}
              placeholder="https://www.example.com/privacy"
            />
          </label>
          <h3 className="support-add-heading">{t("widgetFieldsTitle")}</h3>
          {form.fields.length === 0 ? <p className="support-muted">{t("widgetNoFields")}</p> : null}
          {form.fields.map((f, i) => (
            <div key={i} className="support-line">
              <label className="support-field support-grow">
                {t("widgetFieldLabel", { n: i + 1 })}
                <input
                  className="support-input"
                  value={f.label}
                  onChange={(e) => setField(i, { label: e.target.value, key: ["name", "email"].includes(f.key) ? f.key : "" })}
                />
              </label>
              <label className="support-check">
                <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} />
                {t("widgetRequired")}
              </label>
              <button
                type="button"
                className="shell-btn"
                aria-label={t("widgetRemoveField", { field: f.label || i + 1 })}
                onClick={() => set({ fields: form.fields.filter((_, j) => j !== i) })}
              >
                {t("widgetRemove")}
              </button>
            </div>
          ))}
          {form.fields.length < 6 ? (
            <div className="support-btn-row">
              {form.fields.some((f) => f.key === "name") ? null : (
                <button
                  type="button"
                  className="shell-btn"
                  onClick={() => set({ fields: [...form.fields, { key: "name", label: "Name", required: true }] })}
                >
                  {t("widgetAddName")}
                </button>
              )}
              {form.fields.some((f) => f.key === "email") ? null : (
                <button
                  type="button"
                  className="shell-btn"
                  onClick={() => set({ fields: [...form.fields, { key: "email", label: "Email", required: true }] })}
                >
                  {t("widgetAddEmail")}
                </button>
              )}
              <button
                type="button"
                className="shell-btn"
                onClick={() => set({ fields: [...form.fields, { key: "", label: "", required: false }] })}
              >
                {t("widgetAddField")}
              </button>
            </div>
          ) : null}
        </Card>

        <Card id="messages" title={t("widgetSecMessages")} sub={t("widgetMessagesSub")} canEdit={canEdit}>
          <label className="support-field">
            {t("widgetHandoff")}
            <input
              className="support-input"
              value={form.msgs.handoff ?? ""}
              onChange={(e) => set({ msgs: { ...form.msgs, handoff: e.target.value } })}
              maxLength={300}
            />
          </label>
          <label className="support-field">
            {t("widgetAway")}
            <input
              className="support-input"
              value={form.msgs.away ?? ""}
              onChange={(e) => set({ msgs: { ...form.msgs, away: e.target.value } })}
              maxLength={300}
            />
          </label>
          <div className="support-block">
            <h3 className="support-add-heading">{t("widgetKeywordTitle")}</h3>
            {form.replies.length === 0 ? <p className="support-muted">{t("widgetKeywordNone")}</p> : null}
            {form.replies.map((r, i) => (
              <div key={i} className="support-line">
                <label className="support-field support-keyword">
                  {t("widgetKeyword", { n: i + 1 })}
                  <input
                    className="support-input"
                    value={r.keyword}
                    onChange={(e) => setReply(i, { keyword: e.target.value })}
                    placeholder={t("widgetKeywordPlaceholder")}
                  />
                </label>
                <label className="support-field support-grow">
                  {t("widgetReply", { n: i + 1 })}
                  <input
                    className="support-input"
                    value={r.reply}
                    onChange={(e) => setReply(i, { reply: e.target.value })}
                    placeholder={t("widgetReplyPlaceholder")}
                  />
                </label>
                <button
                  type="button"
                  className="shell-btn"
                  aria-label={t("widgetRemoveReply", { n: i + 1 })}
                  onClick={() => set({ replies: form.replies.filter((_, j) => j !== i) })}
                >
                  {t("widgetRemove")}
                </button>
              </div>
            ))}
            {form.replies.length < 20 ? (
              <div>
                <button
                  type="button"
                  className="shell-btn"
                  onClick={() => set({ replies: [...form.replies, { keyword: "", reply: "" }] })}
                >
                  {t("widgetAddReply")}
                </button>
              </div>
            ) : null}
          </div>
          <div className="support-block">
            <h3 className="support-add-heading">{t("widgetPrefsTitle")}</h3>
            <label className="support-check">
              <input type="checkbox" checked={form.botFirst} onChange={(e) => set({ botFirst: e.target.checked })} />
              {t("widgetBotFirst")}
            </label>
            <label className="support-field">
              {t("widgetAutoClose")}
              <input
                type="number"
                className="support-input support-short"
                min={1}
                max={90}
                value={form.autoClose}
                onChange={(e) => set({ autoClose: e.target.value })}
                placeholder={t("widgetNever")}
              />
            </label>
          </div>
        </Card>

        {otherWebsites.length && canEdit ? (
          <Card title={t("widgetCopyTitle")} sub={t("widgetCopySub")}>
            <div className="support-line">
              <label className="support-field">
                {t("widgetCopyFrom")}
                <select className="shell-select" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="">{t("widgetChooseWebsite")}</option>
                  {otherWebsites.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="shell-btn" disabled={!copyFrom} onClick={() => void copySettings()}>
                {t("widgetCopySettings")}
              </button>
            </div>
          </Card>
        ) : null}
      </SectionNav>
    </div>
  );
}
