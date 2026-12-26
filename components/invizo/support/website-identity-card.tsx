"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Card } from "@/components/invizo/support/layout";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { askFirst } from "@/components/invizo/ui/confirm";

const JSON_HEADERS = { "Content-Type": "application/json" };

type Field = "name" | "slug";

const SLUG = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

/** The website's name and slug, each edited in place. */
export function WebsiteIdentityCard({
  websiteId,
  name,
  slug,
  workspaceSlug,
  canEdit,
}: {
  websiteId: number;
  name: string;
  slug: string;
  workspaceSlug: string | null;
  canEdit: boolean;
}) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const [editing, setEditing] = useState<Field | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [current, setCurrent] = useState({ name, slug });
  // Follow the server's values when they change, without remounting (a remount would drop the saved message).
  const [shown, setShown] = useState({ name, slug });
  if (shown.name !== name || shown.slug !== slug) {
    setShown({ name, slug });
    setCurrent({ name, slug });
  }
  const helpPath = (value: string) => (workspaceSlug ? `/help/${workspaceSlug}/${value}` : null);

  function start(field: Field) {
    setEditing(field);
    setDraft(current[field]);
    setError(null);
    setStatus(null);
  }

  function cancel() {
    setEditing(null);
    setError(null);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const value = editing === "slug" ? draft.trim().toLowerCase() : draft.trim();
    if (editing === "name" && !value) return setError(t("propIdNameRequired"));
    if (editing === "slug" && !SLUG.test(value)) return setError(t("propSlugRules"));
    if (value === current[editing]) return cancel();
    setBusy(true);
    setError(null);
    const response = await fetch(`/api/support/websites/${websiteId}/identity`, {
      method: "PATCH",
      headers: JSON_HEADERS,
      body: JSON.stringify({ [editing]: value }),
    }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    setBusy(false);
    if (!response?.ok) return setError(data?.error ?? (response ? t("propIdCouldNotSave") : t("propIdNoServer")));
    const previous = current.slug;
    setCurrent({ name: data.name, slug: data.slug });
    setStatus(editing === "slug" ? t("propIdSlugSaved", { previous, slug: data.slug }) : t("propIdNameSaved"));
    setEditing(null);
    router.refresh();
  }

  const preview = editing === "slug" ? helpPath(draft.trim().toLowerCase() || "…") : helpPath(current.slug);

  return (
    <Card id="identity" title={t("propIdTitle")} sub={t("propIdSub")}>
      <IdentityRow
        label={t("propIdName")}
        editLabel={t("propIdEditName")}
        value={current.name}
        editing={editing === "name"}
        canEdit={canEdit}
        busy={busy}
        draft={draft}
        error={editing === "name" ? error : null}
        maxLength={80}
        onDraft={setDraft}
        onEdit={() => start("name")}
        onCancel={cancel}
        onSave={save}
      />
      <IdentityRow
        label={t("propIdSlug")}
        editLabel={t("propIdEditSlug")}
        value={current.slug}
        editing={editing === "slug"}
        canEdit={canEdit}
        busy={busy}
        draft={draft}
        error={editing === "slug" ? error : null}
        maxLength={40}
        mono
        hint={editing === "slug" ? t("propIdSlugHint", { rules: t("propSlugRules") }) : null}
        onDraft={(value) => setDraft(value.toLowerCase())}
        onEdit={() => start("slug")}
        onCancel={cancel}
        onSave={save}
      />
      {preview ? (
        <p className="support-muted">
          {rich(t("propIdHelpCenter", { path: preview }), { code: (words) => <code>{words}</code> })}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="support-muted">
          {status}
        </p>
      ) : null}
    </Card>
  );
}

function IdentityRow({
  label,
  editLabel,
  value,
  editing,
  canEdit,
  busy,
  draft,
  error,
  hint,
  maxLength,
  mono,
  onDraft,
  onEdit,
  onCancel,
  onSave,
}: {
  label: string;
  editLabel: string;
  value: string;
  editing: boolean;
  canEdit: boolean;
  busy: boolean;
  draft: string;
  error: string | null;
  hint?: string | null;
  maxLength: number;
  mono?: boolean;
  onDraft: (value: string) => void;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (event: React.FormEvent) => void;
}) {
  const t = useT("supportAdmin");
  const tc = useT("common");
  const id = useId();
  if (!editing) {
    return (
      <div className="support-field">
        <span>{label}</span>
        <div className="support-btn-row">
          <strong
            className={mono ? "support-nowrap" : undefined}
            style={mono ? { fontFamily: "var(--font-mono, ui-monospace, monospace)", fontWeight: 500 } : undefined}
          >
            {value}
          </strong>
          {canEdit ? (
            <button type="button" className="shell-btn" aria-label={editLabel} onClick={onEdit}>
              {t("propIdEdit")}
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <form className="support-field" onSubmit={onSave} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <label htmlFor={id}>{label}</label>
      <div className="support-btn-row">
        <input
          id={id}
          className="support-input support-medium"
          value={draft}
          maxLength={maxLength}
          autoFocus
          spellCheck={false}
          autoCapitalize={mono ? "none" : undefined}
          aria-invalid={Boolean(error)}
          aria-describedby={[error ? `${id}-error` : "", hint ? `${id}-hint` : ""].filter(Boolean).join(" ") || undefined}
          onChange={(e) => onDraft(e.target.value)}
        />
        <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
          {busy ? t("propIdSaving") : tc("save")}
        </button>
        <button type="button" className="shell-btn" disabled={busy} onClick={onCancel}>
          {tc("cancel")}
        </button>
      </div>
      {hint ? (
        <span id={`${id}-hint`} className="support-muted">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-error`} role="alert" className="support-field-error">
          {error}
        </span>
      ) : null}
    </form>
  );
}

/** Taking a website out of use, or back into it. */
export function WebsiteArchiveCard({ websiteId, name, archived }: { websiteId: number; name: string; archived: boolean }) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const change = useSave(
    (next: boolean) => request(`/api/support/websites/${websiteId}`, { method: "PATCH", body: { archived: next } }),
    { done: (_, next) => (next ? t("propArchivedDone") : t("propRestored")), onDone: () => router.refresh() },
  );
  async function toggle() {
    if (!archived && !(await askFirst(t("propArchiveConfirm", { name }), t("propArchive")))) return;
    await change.run(!archived);
  }
  return (
    <Card
      id="archive"
      title={archived ? t("propRestore") : t("propArchive")}
      sub={archived ? t("propArchivedNote", { name }) : t("propArchiveNote")}
    >
      <div className="support-btn-row">
        <button type="button" className="shell-btn" disabled={change.busy} onClick={() => void toggle()}>
          {archived ? t("propRestore") : t("propArchive")}
        </button>
      </div>
    </Card>
  );
}
