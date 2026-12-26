"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { HelpListData } from "@/lib/support/help-admin-types";
import { formatDate } from "@/lib/i18n/format";
import { useLocale, useT } from "@/lib/i18n/client";
import { websitePath } from "@/lib/support/permissions";
import { Card, PageHeader, PageTabs, StatusChip, tabPanelProps } from "@/components/invizo/support/layout";
import { askFirst } from "@/components/invizo/ui/confirm";

const TABS = [
  { id: "articles", labelKey: "helpTabArticles" },
  { id: "gaps", labelKey: "helpTabGaps" },
] as const;

export function HelpAdminList({ websiteId, websiteName, publicUrl, collections, articles, gaps }: HelpListData) {
  const t = useT("supportAdmin");
  const locale = useLocale();
  const base = websitePath(websiteId, "help");
  const router = useRouter();
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("articles");
  const [newCollection, setNewCollection] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function addCollection(event: React.FormEvent) {
    event.preventDefault();
    if (!newCollection.trim()) return;
    setError(null);
    const response = await fetch("/api/support/help/collections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ websiteId, title: newCollection }),
    });
    if (!response.ok)
      return setError(
        ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? t("helpAddCollectionFailed"),
      );
    setNewCollection("");
    router.refresh();
  }

  async function changeCollection(url: string, init: RequestInit, fallback: string) {
    setBusy(true);
    setRowError(null);
    try {
      const response = await fetch(url, init).catch(() => null);
      if (!response?.ok)
        return setRowError(((await response?.json().catch(() => null)) as { error?: string } | null)?.error ?? fallback);
      setEditing(null);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  function renameCollection(event: React.FormEvent) {
    event.preventDefault();
    if (!editing?.title.trim()) return;
    void changeCollection(
      `/api/support/help/collections/${editing.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ websiteId, title: editing.title }),
      },
      t("helpRenameFailed"),
    );
  }

  async function removeCollection(title: string, id: string, count: number) {
    const kept = count === 0 ? t("helpKeptNone") : t("helpKeptStays", { count });
    if (!(await askFirst(t("helpDeleteCollectionConfirm", { title, kept }), t("helpDelete")))) return;
    void changeCollection(
      `/api/support/help/collections/${id}?websiteId=${websiteId}`,
      { method: "DELETE" },
      t("helpDeleteCollectionFailed"),
    );
  }

  function relativeTime(date: Date, now = new Date()) {
    const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
    if (seconds < 60) return t("helpTimeNow");
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return t("helpTimeMinutes", { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t("helpTimeHours", { count: hours });
    const days = Math.floor(hours / 24);
    if (days === 1) return t("helpTimeYesterday");
    if (days < 7) return t("helpTimeDays", { count: days });
    return formatDate(locale, date, { month: "short", day: "numeric" });
  }

  return (
    <div className="support-page">
      <PageHeader
        title={t("helpTitle")}
        sub={t("helpSub", { website: websiteName })}
        actions={
          <>
            {publicUrl ? (
              <a href={publicUrl} target="_blank" rel="noopener noreferrer" className="shell-btn">
                {t("helpViewPublic")}
              </a>
            ) : null}
            <Link href={`${base}/new`} className="shell-btn" data-variant="primary">
              {t("helpNewArticle")}
            </Link>
          </>
        }
      />
      <PageTabs
        label={t("helpTabsLabel")}
        name="help"
        items={TABS.map((item) => ({
          id: item.id,
          label: `${t(item.labelKey)} (${item.id === "articles" ? articles.length : gaps.length})`,
        }))}
        value={tab}
        onChange={setTab}
      />

      {tab === "articles" ? (
        <div {...tabPanelProps("help", "articles")} className="support-split">
          {articles.length === 0 ? (
            <Card title={t("helpNoArticlesTitle")} sub={t("helpNoArticlesSub")}>
              <div>
                <Link href={`${base}/new`} className="shell-btn" data-variant="primary">
                  {t("helpWriteFirst")}
                </Link>
              </div>
            </Card>
          ) : (
            <ul className="support-rows">
              {articles.map((article) => (
                <li key={article.id}>
                  <span className="support-rows-main">
                    <Link href={`${base}/${article.id}`} className="support-rows-title">
                      {article.title}
                    </Link>
                    <span className="support-muted">
                      {t("helpUpdated", {
                        collection: article.collection ?? t("helpNoCollection"),
                        when: relativeTime(new Date(article.updatedAt)),
                      })}
                    </span>
                  </span>
                  <span className="support-btn-row">
                    <StatusChip tone={article.status === "PUBLISHED" ? "ok" : "warn"}>
                      {t(article.status === "PUBLISHED" ? "helpPublished" : "helpDraft")}
                    </StatusChip>
                    {article.unfinished ? (
                      <StatusChip tone="danger">
                        {t(article.status === "PUBLISHED" ? "helpHiddenUnfinished" : "helpUnfinishedChip")}
                      </StatusChip>
                    ) : null}
                    <StatusChip tone={article.botEnabled && !article.unfinished ? "info" : "off"}>
                      {t(!article.botEnabled ? "helpBotOff" : article.unfinished ? "helpBotSkips" : "helpBotCan")}
                    </StatusChip>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Card title={t("helpCollectionsTitle")} sub={t("helpCollectionsSub")}>
            {collections.length === 0 ? (
              <p className="support-muted">{t("helpNoneYet")}</p>
            ) : (
              <ul className="support-counts">
                {collections.map((c) => {
                  const count = articles.filter((a) => a.collection === c.title).length;
                  if (editing?.id === c.id) {
                    return (
                      <li key={c.id}>
                        <form onSubmit={renameCollection} className="support-collection-edit">
                          <input
                            className="support-input"
                            aria-label={t("helpRenameTo", { title: c.title })}
                            value={editing.title}
                            maxLength={80}
                            autoFocus
                            onChange={(e) => {
                              setEditing({ id: c.id, title: e.target.value });
                              setRowError(null);
                            }}
                            onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
                          />
                          <span className="support-btn-row">
                            <button
                              type="submit"
                              className="shell-btn"
                              data-variant="primary"
                              disabled={busy || !editing.title.trim()}
                            >
                              {t("helpSave")}
                            </button>
                            <button
                              type="button"
                              className="shell-btn"
                              disabled={busy}
                              onClick={() => {
                                setEditing(null);
                                setRowError(null);
                              }}
                            >
                              {t("helpCancel")}
                            </button>
                          </span>
                        </form>
                      </li>
                    );
                  }
                  return (
                    <li key={c.id}>
                      <span className="support-rows-main">
                        {c.title}
                        <span className="support-muted">{t("helpArticleCount", { count })}</span>
                      </span>
                      <span className="support-btn-row">
                        <button
                          type="button"
                          className="shell-btn"
                          disabled={busy}
                          aria-label={t("helpRenameAria", { title: c.title })}
                          onClick={() => {
                            setEditing({ id: c.id, title: c.title });
                            setRowError(null);
                          }}
                        >
                          {t("helpRename")}
                        </button>
                        <button
                          type="button"
                          className="shell-btn"
                          disabled={busy}
                          aria-label={t("helpDeleteAria", { title: c.title })}
                          onClick={() => removeCollection(c.title, c.id, count)}
                        >
                          {t("helpDelete")}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {rowError ? (
              <p role="alert" className="support-error">
                {rowError}
              </p>
            ) : null}
            <form onSubmit={addCollection} className="support-block">
              <label className="support-field">
                {t("helpNewCollection")}
                <input
                  className="support-input"
                  value={newCollection}
                  maxLength={80}
                  onChange={(e) => {
                    setNewCollection(e.target.value);
                    setError(null);
                  }}
                />
              </label>
              <button type="submit" className="shell-btn" disabled={!newCollection.trim()}>
                {t("helpAddCollection")}
              </button>
              {error ? (
                <p role="alert" className="support-error">
                  {error}
                </p>
              ) : null}
            </form>
          </Card>
        </div>
      ) : (
        <div {...tabPanelProps("help", "gaps")}>
          {gaps.length === 0 ? (
            <Card title={t("helpNothingMissing")} sub={t("helpNothingMissingSub")} />
          ) : (
            <ul className="support-rows">
              {gaps.map((gap) => (
                <li key={gap.query}>
                  <span className="support-rows-main">
                    <span className="support-rows-title">{gap.query}</span>
                    <span className="support-muted">{t("helpGapLine", { count: gap.searches })}</span>
                  </span>
                  <Link
                    href={`${base}/new?title=${encodeURIComponent(gap.query)}`}
                    className="shell-btn"
                    aria-label={t("helpDraftArticleAria", { query: gap.query })}
                  >
                    {t("helpDraftArticle")}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
