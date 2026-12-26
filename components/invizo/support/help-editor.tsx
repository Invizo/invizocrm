"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { AiCompose } from "@/components/invizo/support/help/ai-compose";
import { CollectionField } from "@/components/invizo/support/help/collection-field";
import { RichEditor } from "@/components/invizo/support/help/rich-editor";
import { Card, PageHeader, StatusChip } from "@/components/invizo/support/layout";
import { useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import type { HelpEditorData } from "@/lib/support/help-admin-types";
import { renderMarkdown } from "@/lib/support/markdown";
import { websitePath } from "@/lib/support/permissions";
import { findPlaceholder } from "@/lib/support/placeholders";
import { askFirst } from "@/components/invizo/ui/confirm";
import styles from "./help.module.css";

export function HelpEditor({ websiteId, collections, article, publicUrl, initialTitle }: HelpEditorData) {
  const router = useRouter();
  const t = useT("supportAdmin");
  const [title, setTitle] = useState(article?.title ?? initialTitle);
  const [body, setBody] = useState(article?.body ?? "");
  const [collectionId, setCollectionId] = useState(article?.collectionId ?? "");
  // Raised when text arrives from outside the editor, so it starts again with it.
  const [version, setVersion] = useState(0);
  const [stream, setStream] = useState(false);
  // The part of an AI draft written into the editor so far.
  const [typing, setTyping] = useState<string | null>(null);
  const [botEnabled, setBotEnabled] = useState(article?.botEnabled ?? true);
  const [status, setStatus] = useState<"idle" | "saving">("idle");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const fields = { title, body, collectionId: collectionId || null, botEnabled };
  const now = JSON.stringify(fields);
  const [saved, setSaved] = useState(now);
  useUnsavedChanges(now !== saved);

  const shown = typing ?? body;
  const preview = useMemo(() => renderMarkdown(shown), [shown]);

  async function request(url: string, method: string, payload?: unknown) {
    setStatus("saving");
    setMessage(null);
    try {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) setMessage({ tone: "error", text: data.error ?? t("helpCouldNotSave") });
      return response.ok ? data : null;
    } catch {
      setMessage({ tone: "error", text: t("helpCouldNotSave") });
      return null;
    } finally {
      setStatus("idle");
    }
  }

  async function save(publish?: "PUBLISHED" | "DRAFT") {
    if (!title.trim()) return setMessage({ tone: "error", text: t("helpAddTitle") });
    const goesPublic = publish === "PUBLISHED" || (article?.status === "PUBLISHED" && publish !== "DRAFT");
    if (goesPublic && unfinished) return setMessage({ tone: "error", text: t("helpPlaceholderMessage", { text: unfinished }) });
    if (!article) {
      const created = await request("/api/support/help/articles", "POST", { websiteId, ...fields });
      if (!created) return;
      setSaved(now);
      if (publish === "PUBLISHED")
        await request(`/api/support/help/articles/${created.id}`, "PATCH", { websiteId, status: "PUBLISHED" });
      router.replace(`${websitePath(websiteId, "help")}/${created.id}`);
      return;
    }
    const ok = await request(`/api/support/help/articles/${article.id}`, "PATCH", {
      websiteId,
      ...fields,
      ...(publish ? { status: publish } : {}),
    });
    if (!ok) return;
    setSaved(now);
    setMessage({
      tone: "ok",
      text: t(publish === "PUBLISHED" ? "helpMsgPublished" : publish === "DRAFT" ? "helpMsgDraft" : "helpMsgSaved"),
    });
    router.refresh();
  }

  async function remove() {
    if (!article || !(await askFirst(t("helpDeleteConfirm"), t("helpDeleteArticle")))) return;
    if (await request(`/api/support/help/articles/${article.id}?websiteId=${websiteId}`, "DELETE"))
      router.push(websitePath(websiteId, "help"));
  }

  const published = article?.status === "PUBLISHED";
  const unfinished = findPlaceholder(title, body);
  // What visitors get depends on the saved text, not on what is being typed.
  const hidden = published && Boolean(findPlaceholder(article?.title, article?.body));

  const saving = status === "saving" || typing !== null;
  const votes = article && article.votes > 0 ? ` ${t("helpVotes", { count: article.votes, helpful: article.helpful ?? 0 })}` : "";

  return (
    <div className="support-page">
      <Link href={websitePath(websiteId, "help")} className="support-link support-manage-back">
        <span aria-hidden>‹ </span>
        {t("helpAllArticles")}
      </Link>
      <PageHeader
        title={t(article ? "helpEditArticle" : "helpNewArticle")}
        sub={`${!article ? t("helpSubNotSaved") : published ? t(hidden ? "helpSubHidden" : "helpSubPublished") : t("helpSubDraft")}${votes}`}
        actions={
          <>
            {article ? (
              <StatusChip tone={published ? "ok" : "warn"}>{t(published ? "helpPublished" : "helpDraft")}</StatusChip>
            ) : null}
            {published && !hidden && publicUrl ? (
              <a href={publicUrl} target="_blank" rel="noopener noreferrer" className="shell-btn">
                {t("helpViewOnPublic")}
              </a>
            ) : null}
            <button type="button" className="shell-btn" disabled={saving} onClick={() => save()}>
              {t("helpSave")}
            </button>
            {published ? (
              <button type="button" className="shell-btn" disabled={saving} onClick={() => save("DRAFT")}>
                {t("helpUnpublish")}
              </button>
            ) : (
              <button
                type="button"
                className="shell-btn"
                data-variant="primary"
                disabled={saving}
                onClick={() => save("PUBLISHED")}
              >
                {t("helpPublish")}
              </button>
            )}
          </>
        }
      />
      {message ? (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={message.tone === "error" ? "support-error" : "support-muted"}
        >
          {message.text}
        </p>
      ) : null}
      {unfinished && typing === null && message?.tone !== "error" ? (
        <p className="support-error" role="status">
          {t(hidden ? "helpUnfinishedHidden" : published ? "helpUnfinishedPublished" : "helpUnfinishedDraft", {
            text: unfinished,
          })}
        </p>
      ) : null}
      <div className="support-editor">
        <Card title={t("helpCardArticle")}>
          <label className="support-field">
            {t("helpFieldTitle")}
            <input className="support-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
          </label>
          <CollectionField websiteId={websiteId} collections={collections} value={collectionId} onChange={setCollectionId} />
          <div className="support-field">
            <span id="article-body-label">{t("helpFieldBody")}</span>
            <RichEditor
              value={body}
              version={version}
              stream={stream}
              onChange={setBody}
              onTyping={setTyping}
              labelledBy="article-body-label"
            />
          </div>
          <AiCompose
            websiteId={websiteId}
            title={title}
            body={body}
            writing={typing !== null}
            onWrite={(next, writeOut) => {
              setTitle(next.title);
              setBody(next.body);
              setStream(writeOut);
              setVersion((v) => v + 1);
            }}
          />
          <label className="support-check">
            <input type="checkbox" checked={botEnabled} onChange={(e) => setBotEnabled(e.target.checked)} />
            {t("helpBotMayAnswer")}
          </label>
        </Card>
        <Card title={t("helpCardPreview")}>
          <div className="support-article">
            <h3>{title || t("helpUntitled")}</h3>
            {/* Escaped markdown render, shared with the public page. */}
            {shown.trim() ? (
              <div className={styles.prose} dangerouslySetInnerHTML={{ __html: preview }} />
            ) : (
              <p className="support-muted">{t("helpPreviewEmpty")}</p>
            )}
          </div>
        </Card>
      </div>
      {article ? (
        <div className="support-archive">
          <p className="support-muted">{t("helpDeleteNote")}</p>
          <button type="button" className="shell-btn" disabled={saving} onClick={remove}>
            {t("helpDeleteArticle")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
