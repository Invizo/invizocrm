"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Card } from "@/components/invizo/support/layout";
import { askFirst } from "@/components/invizo/ui/confirm";

const JSON_HEADERS = { "Content-Type": "application/json" };

export type SavedReply = { id: string; name: string; body: string; websiteId: number | null };
type WebsiteOption = { id: number; name: string };
type Draft = Omit<SavedReply, "id">;
const EMPTY: Draft = { name: "", body: "", websiteId: null };

/** One library for the team. A reply is used in every website, or in the one it is limited to. Each saves on its own. */
export function SavedRepliesCard({
  replies,
  websites,
  canEdit,
}: {
  replies: SavedReply[];
  websites: WebsiteOption[];
  canEdit: boolean;
}) {
  const t = useT("support");
  const router = useRouter();
  const [draft, setDraft] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);

  async function request(url: string, method: string, body?: Draft) {
    setError(null);
    const response = await fetch(url, { method, headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined }).catch(
      () => null,
    );
    if (response?.ok) {
      router.refresh();
      return true;
    }
    setError((await response?.json().catch(() => null))?.error ?? (response ? t("srSaveFailed") : t("srOffline")));
    return false;
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (await request("/api/support/macros", "POST", draft)) setDraft(EMPTY);
  }

  return (
    <Card
      id="macros"
      title={t("srTitle")}
      sub={t("srSub", { contactName: "{{contact_name}}", agentName: "{{agent_name}}" })}
      actions={<span className="support-muted support-nowrap">{t("srCount", { count: replies.length })}</span>}
      canEdit={canEdit}
    >
      {replies.map((reply) => (
        <ReplyRow
          key={reply.id}
          reply={reply}
          websites={websites}
          canEdit={canEdit}
          onSave={(value) => request(`/api/support/macros/${reply.id}`, "PATCH", value)}
          onDelete={() => request(`/api/support/macros/${reply.id}`, "DELETE")}
        />
      ))}
      {replies.length === 0 ? <p className="support-muted">{t("srNone")}</p> : null}
      {canEdit ? (
        <form onSubmit={add} className="support-block">
          <h3 className="support-add-heading">{t("srAddHeading")}</h3>
          <ReplyFields
            value={draft}
            websites={websites}
            onChange={setDraft}
            namePlaceholder={t("srNamePlaceholder")}
            bodyPlaceholder={t("srBodyPlaceholder", { contactName: "{{contact_name}}" })}
          />
          <div>
            <button
              type="submit"
              className="shell-btn"
              data-variant="primary"
              disabled={!draft.name.trim() || !draft.body.trim()}
            >
              {t("srAddButton")}
            </button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}
    </Card>
  );
}

function ReplyFields({
  value,
  websites,
  onChange,
  namePlaceholder,
  bodyPlaceholder,
}: {
  value: Draft;
  websites: WebsiteOption[];
  onChange: (value: Draft) => void;
  namePlaceholder?: string;
  bodyPlaceholder?: string;
}) {
  const t = useT("support");
  return (
    <>
      <div className="support-pair">
        <label className="support-field">
          {t("srFieldName")}
          <input
            className="support-input"
            value={value.name}
            onChange={(e) => onChange({ ...value, name: e.target.value })}
            placeholder={namePlaceholder}
            maxLength={60}
          />
        </label>
        <label className="support-field">
          {t("srFieldUsedIn")}
          <select
            className="shell-select"
            value={value.websiteId ?? ""}
            onChange={(e) => onChange({ ...value, websiteId: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">{t("filterAllWebsites")}</option>
            {websites.map((website) => (
              <option key={website.id} value={website.id}>
                {website.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="support-field">
        {t("srFieldBody")}
        <textarea
          className="support-input"
          value={value.body}
          onChange={(e) => onChange({ ...value, body: e.target.value })}
          placeholder={bodyPlaceholder}
          rows={3}
        />
      </label>
    </>
  );
}

function ReplyRow({
  reply,
  websites,
  canEdit,
  onSave,
  onDelete,
}: {
  reply: SavedReply;
  websites: WebsiteOption[];
  canEdit: boolean;
  onSave: (value: Draft) => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}) {
  const t = useT("support");
  const [value, setValue] = useState<Draft>({ name: reply.name, body: reply.body, websiteId: reply.websiteId });
  const changed = value.name !== reply.name || value.body !== reply.body || value.websiteId !== reply.websiteId;
  return (
    <div className="support-macro" role="group" aria-label={reply.name}>
      <ReplyFields value={value} websites={websites} onChange={setValue} />
      {canEdit ? (
        <div className="support-btn-row">
          <button
            type="button"
            className="shell-btn"
            aria-label={t("srSaveAria", { name: reply.name })}
            disabled={!changed || !value.name.trim() || !value.body.trim()}
            onClick={() => void onSave(value)}
          >
            {t("srSave")}
          </button>
          <button
            type="button"
            className="shell-btn"
            aria-label={t("srDeleteAria", { name: reply.name })}
            onClick={async () => {
              if (await askFirst(t("srDeleteConfirm", { name: reply.name }), t("srDelete"))) void onDelete();
            }}
          >
            {t("srDelete")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
