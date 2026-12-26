"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PanelRightClose, Settings } from "lucide-react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Panel, PanelCard, Row, useCollapsedCards } from "@/components/invizo/support/inbox-panel-card";
import { AskedAbout, PersonCard } from "@/components/invizo/support/inbox-person";
import { Avatar } from "@/components/invizo/support/layout";
import type { TicketActions } from "@/components/invizo/support/ticket-pane";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import type { InboxAi, InboxDetail, InboxHelp } from "@/lib/support/inbox-types";
import { websitePath } from "@/lib/support/permissions";

const PRIORITY_KEY = { LOW: "priorityLow", NORMAL: "priorityNormal", HIGH: "priorityHigh", URGENT: "priorityUrgent" } as const;
const RATING_KEY = { happy: "ratingGood", neutral: "ratingOkay", unhappy: "ratingBad" } as const;
const MAX_TAG = 32;
const ICON = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;

/** Tags show at once; the server answer replaces them on the next refresh. */
function Tags({ initial, canWrite, actions }: { initial: string[]; canWrite: boolean; actions: TicketActions }) {
  const t = useT("support");
  const [tags, setTags] = useState(initial);
  const [draft, setDraft] = useState("");

  async function save(next: string[]) {
    const before = tags;
    setTags(next);
    if (!(await actions.patch({ tags: next }))) setTags(before);
  }

  function add(event: React.FormEvent) {
    event.preventDefault();
    const tag = draft.trim().toLowerCase().slice(0, MAX_TAG);
    setDraft("");
    if (tag && !tags.includes(tag)) void save([...tags, tag]);
  }

  return (
    <div className="support-tags">
      {tags.map((tag) => (
        <span key={tag} className="support-tag">
          {tag}
          {canWrite ? (
            <button
              type="button"
              aria-label={t("tagRemove", { tag })}
              disabled={actions.busy}
              onClick={() => void save(tags.filter((x) => x !== tag))}
            >
              ×
            </button>
          ) : null}
        </span>
      ))}
      {canWrite ? (
        <form onSubmit={add}>
          <input
            className="support-input"
            aria-label={t("tagAdd")}
            placeholder={t("tagPlaceholder")}
            value={draft}
            maxLength={MAX_TAG}
            onChange={(e) => setDraft(e.target.value)}
          />
        </form>
      ) : tags.length === 0 ? (
        <span className="support-muted">{t("tagNone")}</span>
      ) : null}
    </div>
  );
}

/** Who the visitor is: what they gave, where they were, and what the website itself vouches for. */
function VisitorCard({ detail, actions }: { detail: InboxDetail; actions: TicketActions }) {
  const t = useT("support");
  const { identity } = detail;
  return (
    <PanelCard
      cardKey="visitor"
      title={t("cardVisitor")}
      head={
        <div className="support-person">
          <Avatar name={detail.visitorLabel} size={40} />
          <div>
            <h2>{detail.visitorLabel}</h2>
            <span>{detail.requesterEmail ?? t("visitorNoEmail")}</span>
          </div>
        </div>
      }
    >
      <AskedAbout detail={detail} />
      <dl className="support-kv">
        <Row k={t("kPhone")}>
          {detail.requesterPhone ? (
            <a href={`tel:${detail.requesterPhone}`} className="support-link">
              {detail.requesterPhone}
            </a>
          ) : (
            t("notGiven")
          )}
        </Row>
        {detail.page ? <Row k={t("kPage")}>{detail.page}</Row> : null}
        {identity ? (
          <>
            <Row k={t("kIdentity")}>{identity.verified ? t("identityVerified") : t("identityNotVerified")}</Row>
            <Row k={t("kUserId")}>{identity.userId}</Row>
            {identity.attributes.map((a) => (
              <Row key={a.key} k={a.key}>
                {a.value}
              </Row>
            ))}
          </>
        ) : null}
      </dl>
      <Tags key={detail.tags.join("|")} initial={detail.tags} canWrite={detail.access.canClose} actions={actions} />
    </PanelCard>
  );
}

const FLOW_KEY = { RUNNING: "flowRunning", FINISHED: "flowFinished", HANDED: "flowHanded" } as const;

function FlowCard({ flow }: { flow: NonNullable<InboxDetail["flow"]> }) {
  const t = useT("support");
  return (
    <PanelCard cardKey="flow" title={t("cardFlow")}>
      <dl className="support-kv">
        <Row k={t("kFlow")}>{flow.name}</Row>
        <Row k={t("kState")}>{t(FLOW_KEY[flow.status])}</Row>
      </dl>
      {flow.entries.length ? (
        <ol className="support-flow-log" aria-label={t("flowLog")}>
          {flow.entries.map((entry, index) => (
            <li key={index}>
              <span>{entry.label}</span>
              {entry.value}
            </li>
          ))}
        </ol>
      ) : (
        <p className="support-muted">{t("flowEmpty")}</p>
      )}
    </PanelCard>
  );
}

function ConversationCard({ detail, actions }: { detail: InboxDetail; actions: TicketActions }) {
  const t = useT("support");
  const c = useT("common");
  const f = useFormat();
  const { canClose: canWrite, canAssignOthers, canEscalate } = detail.access;
  const [escalating, setEscalating] = useState(false);
  const [escalation, setEscalation] = useState<{ level: "agent" | "manager"; note: string }>({ level: "agent", note: "" });
  const { busy } = actions;
  return (
    <PanelCard cardKey="conversation" title={t("cardConversation")}>
      <dl className="support-kv">
        <Row k={t("kWebsite")}>
          {detail.website.archived ? t("archivedName", { name: detail.website.name }) : detail.website.name}
        </Row>
        {detail.website.responsible.length ? <Row k={t("kResponsible")}>{detail.website.responsible.join(", ")}</Row> : null}
        <Row k={t("kAssigned")}>{detail.assigned === "me" ? t("youLabel") : (detail.assigneeName ?? t("nobodyYet"))}</Row>
        <Row k={t("kPriority")}>
          <select
            aria-label={t("kPriority")}
            className="shell-select"
            value={detail.priority}
            disabled={busy || !canWrite}
            onChange={(e) => void actions.patch({ priority: e.target.value })}
          >
            {Object.entries(PRIORITY_KEY).map(([id, key]) => (
              <option key={id} value={id}>
                {t(key)}
              </option>
            ))}
          </select>
        </Row>
        <Row k={t("kCreated")}>{f.dateTime(detail.createdAt)}</Row>
        <Row k={t("kFirstReply")}>{detail.firstResponseAt ? f.dateTime(detail.firstResponseAt) : t("kNotYet")}</Row>
        {detail.dueAt && !detail.firstResponseAt ? <Row k={t("kRespondBy")}>{f.dateTime(detail.dueAt)}</Row> : null}
        {detail.resolution ? (
          <Row k={t("kTimeToSolve")}>
            <span className="support-target" data-state={RESOLUTION_TONE[detail.resolution.state]}>
              {detail.resolution.label}
            </span>
          </Row>
        ) : null}
        {detail.rating ? (
          <Row k={t("kRating")}>
            {t(RATING_KEY[detail.rating.value])}
            {detail.rating.comment ? `: ${detail.rating.comment}` : ""}
          </Row>
        ) : null}
      </dl>
      {canWrite ? (
        <div className="support-btn-row">
          <button
            type="button"
            className="shell-btn"
            disabled={busy}
            onClick={() => void actions.patch({ assigneeId: detail.assigned === "me" ? null : "me" })}
          >
            {detail.assigned === "me" ? t("unassignMe") : detail.assigned === "other" ? t("takeOver") : t("bulkAssignMe")}
          </button>
          {canEscalate && !escalating ? (
            <button type="button" className="shell-btn" disabled={busy} onClick={() => setEscalating(true)}>
              {t("escalate")}
            </button>
          ) : null}
        </div>
      ) : null}
      {canAssignOthers && !detail.teammates.length ? (
        <p className="support-muted">
          {rich(t("noTeammates"), {
            link: (words) => (
              <Link href="/support/team" className="support-link">
                {words}
              </Link>
            ),
          })}
        </p>
      ) : null}
      {detail.teammates.length && canAssignOthers ? (
        <>
          <select
            aria-label={t("assignTeammateAria")}
            className="shell-select"
            value={detail.teammates.some((m) => m.id === detail.assigneeId) ? detail.assigneeId! : ""}
            disabled={busy}
            onChange={(e) => e.target.value && void actions.forward(e.target.value)}
          >
            <option value="" disabled={Boolean(detail.assigneeId)}>
              {detail.assigned === "me"
                ? t("assignedToYou")
                : detail.assigneeName
                  ? t("assignedTo", { name: detail.assigneeName })
                  : t("assignTeammateAria")}
            </option>
            {detail.teammates.some((m) => m.responsible) ? (
              <>
                <optgroup label={t("responsibleFor", { website: detail.website.name })}>
                  {detail.teammates
                    .filter((m) => m.responsible)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </optgroup>
                <optgroup label={t("otherMembers")}>
                  {detail.teammates
                    .filter((m) => !m.responsible)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </optgroup>
              </>
            ) : (
              detail.teammates.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))
            )}
          </select>
          <p className="support-muted">{t("notifiedNote")}</p>
        </>
      ) : null}
      {canEscalate && escalating ? (
        <>
          <select
            aria-label={t("escalateTo")}
            className="shell-select"
            value={escalation.level}
            onChange={(e) => setEscalation({ ...escalation, level: e.target.value as "agent" | "manager" })}
          >
            <option value="agent">{t("escalateAgent")}</option>
            <option value="manager">{t("escalateManager")}</option>
          </select>
          <textarea
            className="support-input"
            aria-label={t("escalateWhy")}
            required
            rows={3}
            maxLength={2000}
            value={escalation.note}
            onChange={(e) => setEscalation({ ...escalation, note: e.target.value })}
            placeholder={t("escalateHint")}
          />
          <div className="support-btn-row">
            <button
              type="button"
              className="shell-btn"
              data-variant="primary"
              disabled={busy || !escalation.note.trim()}
              onClick={async () => {
                if (await actions.escalate(escalation.level, escalation.note)) setEscalating(false);
              }}
            >
              {t("escalate")}
            </button>
            <button type="button" className="shell-btn" onClick={() => setEscalating(false)}>
              {c("cancel")}
            </button>
          </div>
        </>
      ) : null}
    </PanelCard>
  );
}

/** How the time-to-solve states borrow the first-reply colors: close is a warning, past is an alert. Each also says so in words. */
const RESOLUTION_TONE = {
  ok: "ok",
  due_soon: "breaching",
  overdue: "breached",
  solved_on_time: "ok",
  solved_late: "breached",
} as const;

/** The AI summary of the conversation, for the team only. Written on request, and by itself when the chatbot hands over. */
function SummaryCard({ detail, ai, actions }: { detail: InboxDetail; ai: InboxAi; actions: TicketActions }) {
  const t = useT("support");
  const router = useRouter();
  const [working, setWorking] = useState<"write" | "note" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noted, setNoted] = useState(false);
  const { summary } = detail;

  async function write() {
    setWorking("write");
    setError(null);
    setNoted(false);
    const res = await fetch(`/api/support/tickets/${detail.id}/summary`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ websiteId: detail.websiteId }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string } | null;
    setWorking(null);
    if (!res?.ok) return setError(data?.error ?? t("summaryFailed"));
    router.refresh();
  }

  async function addNote() {
    if (!summary) return;
    setWorking("note");
    const body = [
      t("summaryNote", { text: summary.text }),
      ...(summary.points.length ? [t("summaryNoteOpen"), ...summary.points.map((point) => `- ${point}`)] : []),
    ].join("\n");
    setNoted(await actions.note(body));
    setWorking(null);
  }

  const canAsk = ai.provider && ai.consent;
  return (
    <PanelCard cardKey="summary" title={t("cardSummary")}>
      {summary ? (
        <>
          <p className="support-summary-text">{summary.text}</p>
          {summary.points.length ? (
            <>
              <p className="support-muted">{t("summaryStill")}</p>
              <ul className="support-summary-points">
                {summary.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="support-muted">
            {t("summaryMeta", { source: summary.atHandoff ? t("summaryByAiHandoff") : t("summaryByAi"), when: summary.when })}
          </p>
          {summary.stale ? <p className="support-summary-stale">{t("summaryStale")}</p> : null}
        </>
      ) : canAsk ? (
        <p className="support-muted">{t("summaryNone")}</p>
      ) : null}
      {!ai.provider ? <p className="support-muted">{t("summaryNoProvider")}</p> : null}
      {ai.provider && !ai.consent ? (
        <p className="support-muted">
          {rich(t("summaryConsent"), {
            link: (words) => (
              <Link href="/settings/support#ai" className="support-link">
                {words}
              </Link>
            ),
          })}
        </p>
      ) : null}
      {canAsk || summary ? (
        <div className="support-btn-row">
          {canAsk ? (
            <button type="button" className="shell-btn" disabled={working !== null} onClick={() => void write()}>
              {working === "write" ? t("summarizing") : summary ? t("summaryUpdate") : t("summarize")}
            </button>
          ) : null}
          {summary && detail.access.canClose ? (
            <button
              type="button"
              className="shell-btn"
              disabled={working !== null || actions.busy || noted}
              onClick={() => void addNote()}
            >
              {noted ? t("noteAdded") : t("noteAdd")}
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}
    </PanelCard>
  );
}

type Hit = { id: string; title: string; slug: string };

function HelpCard({ help, onInsert }: { help: InboxHelp; onInsert?: (text: string) => void }) {
  const t = useT("support");
  const websiteId = help.websiteId;
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ q: string; hits: Hit[] } | null>(null);
  const term = q.trim();

  // Waits for a pause in typing; a slower answer for an older term is dropped.
  useEffect(() => {
    if (!term) return;
    let stale = false;
    const timer = window.setTimeout(async () => {
      const res = await fetch(`/api/support/help/articles?websiteId=${websiteId}&q=${encodeURIComponent(term)}`, {
        cache: "no-store",
      }).catch(() => null);
      const data = res?.ok ? ((await res.json().catch(() => null)) as { hits: Hit[] } | null) : null;
      if (!stale) setFound({ q: term, hits: data?.hits ?? [] });
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [websiteId, term]);

  const hits = term && found?.q === term ? found.hits : null;
  return (
    <PanelCard
      cardKey="help"
      title={t("cardHelp")}
      actions={
        help.canManage ? (
          <Link
            href={websitePath(websiteId, "help")}
            className="shell-icon-btn support-panel-btn"
            data-variant="ghost"
            aria-label={t("helpManage")}
            title={t("helpManage")}
          >
            <Settings {...ICON} />
          </Link>
        ) : null
      }
    >
      {help.base ? (
        <>
          <input
            type="search"
            className="support-input"
            aria-label={t("helpSearch")}
            placeholder={t("helpSearch")}
            value={q}
            maxLength={200}
            onChange={(e) => setQ(e.target.value)}
          />
          {hits ? (
            hits.length ? (
              <ul className="support-nav-list" aria-label={t("helpMatching")}>
                {hits.map((hit) => {
                  const path = `${help.base}/articles/${hit.slug}`;
                  return (
                    <li key={hit.id}>
                      {onInsert ? (
                        <button
                          type="button"
                          className="support-nav-item"
                          onClick={() => onInsert(`${window.location.origin}${path}`)}
                        >
                          <span>
                            {hit.title}
                            <small>{t("helpInsertLink")}</small>
                          </span>
                        </button>
                      ) : (
                        <a href={path} target="_blank" rel="noopener noreferrer" className="support-nav-item">
                          <span>
                            {hit.title}
                            <small>{t("helpNewTab")}</small>
                          </span>
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="support-muted" role="status">
                {t("helpNoMatch")}
              </p>
            )
          ) : (
            <ul className="support-nav-list" aria-label={t("helpCollections")}>
              {help.collections.map((c) => (
                <li key={c.id}>
                  <a
                    href={`${help.base}/collections/${c.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="support-nav-item"
                  >
                    <span>
                      {c.title}
                      <small>{t("helpArticles", { count: c.count })}</small>
                    </span>
                    <span aria-hidden>›</span>
                  </a>
                </li>
              ))}
              {help.collections.length === 0 ? <li className="support-muted">{t("helpNoCollections")}</li> : null}
            </ul>
          )}
        </>
      ) : (
        <p className="support-muted">{t("helpNotSetup")}</p>
      )}
    </PanelCard>
  );
}
/**
 * The column beside an open conversation: who the visitor is, what was agreed about the work, and the help center at
 * hand. It folds away as a whole; the button in the conversation's header brings it back.
 */
export function InboxContext({
  detail,
  help,
  ai,
  actions,
  onInsert,
  onClose,
}: {
  detail: InboxDetail;
  help: InboxHelp | null;
  ai: InboxAi;
  actions: TicketActions;
  onInsert?: (text: string) => void;
  onClose: () => void;
}) {
  const t = useT("support");
  const panel = useCollapsedCards();
  return (
    <aside id="support-details" className="support-context" aria-label={t("detailsLabel")}>
      <Panel.Provider value={panel}>
        <button
          type="button"
          className="shell-icon-btn support-context-close"
          aria-expanded
          aria-controls="support-details"
          aria-label={t("detailsHide")}
          title={t("detailsHideTitle")}
          onClick={onClose}
        >
          <PanelRightClose {...ICON} />
        </button>
        <VisitorCard detail={detail} actions={actions} />
        <PersonCard detail={detail} />
        <ConversationCard detail={detail} actions={actions} />
        <SummaryCard detail={detail} ai={ai} actions={actions} />
        {detail.flow ? <FlowCard flow={detail.flow} /> : null}
        {help ? <HelpCard key={help.websiteId} help={help} onInsert={onInsert} /> : null}
      </Panel.Provider>
    </aside>
  );
}
