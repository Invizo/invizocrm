"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ChannelTag } from "@/components/invizo/support/line";
import { SlidersHorizontal } from "lucide-react";
import { INBOX_VIEWS, type InboxView as View } from "@/lib/support/views";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { viewLabel } from "@/components/invizo/support/inbox-text";
import type { InboxFilterChoices } from "@/lib/support/inbox-filters";
import { isPanelShortcut } from "@/lib/support/inbox-panel";
import type {
  InboxAi,
  InboxDetail,
  InboxHelp,
  InboxMacro,
  InboxWebsiteOption,
  InboxQuery,
  InboxRow,
  InboxTeammate,
} from "@/lib/support/inbox-types";
import { BulkBar } from "@/components/invizo/support/bulk-bar";
import { useCollapsedCards } from "@/components/invizo/support/inbox-panel-card";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Avatar } from "@/components/invizo/support/layout";
import { setShellFocus } from "@/components/invizo/layout/shell-focus";
import { PresenceBeat } from "@/components/invizo/support/presence-beat";
import { StarButton } from "@/components/invizo/support/star-button";
import { TicketPane } from "@/components/invizo/support/ticket-pane";
import { useInboxPulse } from "@/components/invizo/support/use-inbox-pulse";

const PRIORITY_KEY = { URGENT: "priorityUrgent", HIGH: "priorityHigh", NORMAL: "priorityNormal", LOW: "priorityLow" } as const;
const FILTERS = [
  { view: "inbox", labelKey: "filterOpen" },
  { view: "mine", labelKey: "filterMine" },
  { view: "unassigned", labelKey: "filterUnassigned" },
] as const satisfies readonly { view: View; labelKey: string }[];
const MORE_VIEWS = INBOX_VIEWS.filter((v) => !FILTERS.some((f) => f.view === v.id));

export function inboxHref(query: Partial<InboxQuery>) {
  const p = new URLSearchParams();
  if (query.view && query.view !== "inbox") p.set("view", query.view);
  if (query.q) p.set("q", query.q);
  if (query.breaching) p.set("breaching", "1");
  if (query.assignee) p.set("assignee", query.assignee);
  if (query.priority) p.set("priority", query.priority);
  if (query.tag) p.set("tag", query.tag);
  if (query.property) p.set("property", query.property);
  if (query.branch) p.set("branch", query.branch);
  if (query.website) p.set("website", query.website);
  if (query.pages && query.pages > 1) p.set("pages", String(query.pages));
  if (query.ticket) p.set("ticket", query.ticket);
  const qs = p.toString();
  return qs ? `/support/inbox?${qs}` : "/support/inbox";
}

// Outside the component so the position survives the list being hidden behind an open conversation on a narrow screen.
let listTop = 0;

/** One filter whose first option means "no filter". Not shown when conversations offer nothing to pick from. */
function Choice({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: string | null | undefined;
  options: { value: string; label: string }[];
  onPick: (value: string | null) => void;
}) {
  if (!options.length && !value) return null;
  return (
    <select aria-label={label} className="shell-select" value={value ?? ""} onChange={(e) => onPick(e.target.value || null)}>
      <option value="">{label}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/** Searches shortly after typing stops, and at once on Enter. */
function Search({ initial, onSearch }: { initial: string; onSearch: (q: string) => void }) {
  const t = useT("support");
  const [q, setQ] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [sent, setSent] = useState(initial);
  // The address changed by itself (a cleared search, the back button): the field follows it.
  if (initial !== seen) {
    setSeen(initial);
    if (initial !== sent) {
      setQ(initial);
      setSent(initial);
    }
  }
  const search = useEffectEvent((value: string) => {
    setSent(value);
    onSearch(value);
  });
  const wanted = q.trim().slice(0, 80);
  useEffect(() => {
    if (wanted === sent) return;
    const timer = setTimeout(() => search(wanted), 300);
    return () => clearTimeout(timer);
  }, [wanted, sent]);
  return (
    <form
      className="support-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        setSent(wanted);
        onSearch(wanted);
      }}
    >
      <label htmlFor="support-search" className="sr-only">
        {t("searchLabel")}
      </label>
      <input
        id="support-search"
        type="search"
        className="support-input"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("searchPlaceholder")}
        maxLength={80}
      />
    </form>
  );
}

export function InboxView(props: {
  agentName: string;
  query: InboxQuery;
  /** The website filter in effect: "all", "mine" or a website id. */
  filter: string;
  /** What the filter is when the address names none; picking it again drops it from the address. */
  defaultFilter: string;
  /** The member is responsible for at least one website, so "My websites" is offered. */
  hasOwn: boolean;
  /** Ids of the websites in view, for the live refresh. */
  scopeIds: number[];
  websites: InboxWebsiteOption[];
  counts: Record<View, number>;
  rows: InboxRow[];
  choices: InboxFilterChoices;
  canShowMore: boolean;
  detail: InboxDetail | null;
  macros: InboxMacro[];
  attention: number;
  help: InboxHelp | null;
  ai: InboxAi;
  team: InboxTeammate[];
  /** The address names a conversation that this member may not see. */
  refused: boolean;
}) {
  const t = useT("support");
  const {
    agentName,
    query,
    filter,
    defaultFilter,
    hasOwn,
    scopeIds,
    websites,
    counts,
    rows,
    detail,
    macros,
    attention,
    help,
    ai,
    team,
    choices,
    canShowMore,
    refused,
  } = props;
  const router = useRouter();
  const { typing: visitorTyping, colleague, writing, reconnecting } = useInboxPulse(scopeIds, detail?.id ?? null);
  const own = websites.filter((website) => scopeIds.includes(website.id)).map((website) => website.name);
  const [contextOpen, setContextOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Another view or filter is another list, so what was ticked and reported for this one is dropped.
  const go = (patch: Partial<InboxQuery>) => {
    setTicked(new Set());
    setBulkResult(null);
    router.push(inboxHref({ ...query, ticket: null, pages: 1, ...patch }));
  };
  // Ticked rows. A row that left the list (solved, snoozed, another view) is no longer counted.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [bulkResult, setBulkResult] = useState<string | null>(null);
  const chosen = rows.filter((row) => ticked.has(row.id)).map((row) => row.id);
  const allChosen = rows.length > 0 && chosen.length === rows.length;
  const headBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (headBox.current) headBox.current.indeterminate = chosen.length > 0 && !allChosen;
  }, [chosen.length, allChosen]);
  const tick = (id: string, on: boolean) => {
    setBulkResult(null);
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const { branches } = useWorkspace();
  const filtered = Boolean(
    query.q || query.breaching || query.assignee || query.priority || query.tag || query.property || query.branch,
  );
  // Outside the default view a search covers that view alone, so an empty result says which and offers the rest.
  const searchedView = query.q && query.view !== "inbox" ? viewLabel(t, query.view) : null;
  const searchingAll = Boolean(query.q) && query.view === "inbox";
  const showStatus = query.view !== "pending" && query.view !== "solved";
  const open = Boolean(detail) || refused;
  // The whole details column can be put away. Saved with the folded cards, so it holds across conversations and reloads.
  const { collapsed: folded, toggle: fold } = useCollapsedCards();
  const panelHidden = Boolean(folded.panel);
  const moreView = MORE_VIEWS.some((v) => v.id === query.view);
  const filterCount = [
    filter !== defaultFilter,
    query.breaching,
    Boolean(query.assignee),
    Boolean(query.priority),
    Boolean(query.tag),
    Boolean(query.property),
    Boolean(query.branch),
  ].filter(Boolean).length;
  // A link that carries a filter opens with the filters showing, so a short list explains itself.
  const [filtersOpen, setFiltersOpen] = useState(filterCount > 0);
  /** Wide enough for three columns: the details stand beside the conversation. Narrower, they open over the conversation. */
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const watch = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 1100));
    watch.observe(root);
    return () => watch.disconnect();
  }, []);
  /** Below three columns the details lie over the conversation and open on request; beside it they stay until hidden. */
  const overlaid = () => {
    const panel = rootRef.current?.querySelector(".support-context");
    return panel ? getComputedStyle(panel).position === "absolute" : false;
  };
  const toggleContext = () => {
    if (overlaid()) return setContextOpen((value) => !value);
    fold("panel");
  };
  const closeContext = () => setContextOpen(false);

  // An open conversation takes the width: the shell folds its sidebar to icons until the agent leaves or re-opens it.
  useLayoutEffect(() => {
    setShellFocus(open);
    return () => setShellFocus(false);
  }, [open]);

  // "]" folds and unfolds the details from anywhere but a field.
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !isPanelShortcut(event)) return;
    event.preventDefault();
    toggleContext();
  });
  useEffect(() => {
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  // Back from a conversation on a narrow screen: the list returns where the agent left it.
  useLayoutEffect(() => {
    if (!open && listRef.current) listRef.current.scrollTop = listTop;
  }, [open]);

  // On a narrow screen the details lie over the conversation, so focus goes with them and comes back on closing.
  useEffect(() => {
    if (!contextOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    rootRef.current?.querySelector<HTMLElement>(".support-context-close")?.focus();
    const onKey = (e: KeyboardEvent) => {
      // One press closes one layer: a dialog opened from the details goes first.
      const inDialog = e.target instanceof Element && e.target.closest("dialog[open]");
      if (e.key === "Escape" && !e.defaultPrevented && !inDialog) setContextOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [contextOpen]);

  return (
    <div
      ref={rootRef}
      className="support-inbox"
      data-open={open ? "true" : "false"}
      data-context={contextOpen ? "true" : "false"}
      data-panel={panelHidden ? "hidden" : undefined}
    >
      <header className="support-inbox-head">
        <h1>{t("inboxTitle")}</h1>
        {attention ? (
          <span className="support-count" title={t("inboxAttentionTitle")}>
            {t("inboxAttention", { count: attention })}
          </span>
        ) : null}
        <span className="support-inbox-live" role="status">
          {reconnecting ? t("inboxReconnecting") : ""}
        </span>
        <span className="support-inbox-presence">
          <PresenceBeat />
        </span>
      </header>

      <div className="support-columns">
        <section className="support-col support-list" aria-label={t("conversationsLabel")}>
          <div className="support-list-head">
            <div className="support-search-row">
              <Search initial={query.q} onSearch={(q) => router.replace(inboxHref({ ...query, q, pages: 1 }))} />
              <button
                type="button"
                className="shell-icon-btn support-filter-btn"
                aria-expanded={filtersOpen}
                aria-controls="support-filters"
                aria-label={filterCount === 0 ? t("filtersButton") : t("filtersOn", { count: filterCount })}
                title={t("filtersButton")}
                onClick={() => setFiltersOpen((value) => !value)}
              >
                <SlidersHorizontal size={16} strokeWidth={1.8} aria-hidden />
                {filterCount ? (
                  <span className="support-filter-count" aria-hidden>
                    {filterCount}
                  </span>
                ) : null}
              </button>
            </div>
            <div id="support-filters" className="support-filter-block" hidden={!filtersOpen}>
              {websites.length > 1 ? (
                <select
                  aria-label={t("filterWebsite")}
                  className="shell-select support-prop-filter"
                  value={filter}
                  onChange={(e) => go({ website: e.target.value === defaultFilter ? null : e.target.value })}
                >
                  <option value="all">{t("filterAllWebsites")}</option>
                  {hasOwn ? <option value="mine">{t("filterMyWebsites")}</option> : null}
                  {websites.map((website) => (
                    <option key={website.id} value={website.id}>
                      {website.archived ? t("archivedName", { name: website.name }) : website.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {filter === "mine" ? (
                <p className="support-muted">
                  {rich(t("filterMineNote", { names: own.join(", ") }), {
                    link: (words) => (
                      <Link href={inboxHref({ ...query, ticket: null, website: "all" })} className="support-link">
                        {words}
                      </Link>
                    ),
                  })}
                </p>
              ) : null}
              <div className="support-selects">
                <Choice
                  label={t("filterAnyone")}
                  value={query.assignee}
                  options={choices.people.map((person) => ({ value: person.id, label: person.name }))}
                  onPick={(assignee) => go({ assignee })}
                />
                <Choice
                  label={t("filterAnyPriority")}
                  value={query.priority}
                  options={Object.entries(PRIORITY_KEY).map(([value, key]) => ({ value, label: t(key) }))}
                  onPick={(priority) => go({ priority: priority as InboxQuery["priority"] })}
                />
                <Choice
                  label={t("filterAnyTag")}
                  value={query.tag}
                  options={choices.tags.map((tag) => ({ value: tag, label: tag }))}
                  onPick={(tag) => go({ tag })}
                />
                <Choice
                  label={t("filterAnyProperty")}
                  value={query.property}
                  options={choices.properties.map((property) => ({ value: property.id, label: property.name }))}
                  onPick={(property) => go({ property })}
                />
                <Choice
                  label={t("filterAnyBranch")}
                  value={query.branch}
                  options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
                  onPick={(branch) => go({ branch })}
                />
              </div>
              <div className="support-filters">
                <button
                  type="button"
                  className="support-pill"
                  aria-pressed={query.breaching}
                  onClick={() => go({ breaching: !query.breaching })}
                >
                  {t("filterDueSoon")}
                </button>
                {filterCount ? (
                  <button
                    type="button"
                    className="support-link"
                    onClick={() =>
                      go({
                        website: null,
                        breaching: false,
                        assignee: null,
                        priority: null,
                        tag: null,
                        property: null,
                        branch: null,
                      })
                    }
                  >
                    {t("filterClear")}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="support-view-tabs" role="group" aria-label={t("filterShow")}>
              {/* A search from the Open tab covers every status, so that tab is not shown as the filter; picking it ends the search. */}
              {FILTERS.map((f) => (
                <button
                  key={f.view}
                  type="button"
                  aria-pressed={query.view === f.view && !(searchingAll && f.view === "inbox")}
                  onClick={() => go(f.view === "inbox" ? { view: f.view, q: "" } : { view: f.view })}
                >
                  {t(f.labelKey)}
                  <span>{counts[f.view]}</span>
                </button>
              ))}
              <select
                aria-label={t("filterMoreViews")}
                className="shell-select"
                data-on={moreView ? "true" : undefined}
                value={moreView ? query.view : ""}
                onChange={(e) => go({ view: (e.target.value || "inbox") as View })}
              >
                <option value="">{t("filterMore")}</option>
                {MORE_VIEWS.map((v) => (
                  <option key={v.id} value={v.id}>{`${viewLabel(t, v.id)} (${counts[v.id]})`}</option>
                ))}
              </select>
            </div>
            {searchingAll ? (
              <p className="support-muted" role="status">
                {t("searchAllNote")}
              </p>
            ) : null}
          </div>

          {/* Always present, so a screen reader hears the line when it appears. */}
          <div aria-live="polite">
            {writing ? <p className="support-writing">{t("writingNote", { website: writing })}</p> : null}
          </div>

          {rows.length ? (
            <div className="support-select-all">
              <label className="support-check">
                <input
                  ref={headBox}
                  type="checkbox"
                  checked={allChosen}
                  onChange={(e) => {
                    setBulkResult(null);
                    setTicked(e.target.checked ? new Set(rows.map((row) => row.id)) : new Set());
                  }}
                />
                {rows.length === 1 ? t("selectOne") : t("selectAll", { count: rows.length })}
              </label>
            </div>
          ) : null}
          {chosen.length ? (
            <BulkBar
              ids={chosen}
              team={team}
              onDone={(message) => {
                setBulkResult(message);
                setTicked(new Set());
              }}
              onClear={() => setTicked(new Set())}
            />
          ) : null}
          <p className="support-bulk-result" role="status">
            {chosen.length ? "" : bulkResult}
          </p>

          <div
            ref={listRef}
            className="support-scroll"
            onScroll={(e) => {
              if (e.currentTarget.offsetParent) listTop = e.currentTarget.scrollTop;
            }}
          >
            {rows.length === 0 ? (
              <div className="support-empty">
                <p className="support-muted">
                  {searchedView
                    ? t("emptySearchedView", { view: searchedView })
                    : filtered
                      ? t("emptyFiltered")
                      : query.view === "snoozed"
                        ? t("emptySnoozed")
                        : t("emptyDefault")}
                </p>
                {searchedView ? (
                  <p>
                    <Link href={inboxHref({ view: "inbox", q: query.q })} className="support-link">
                      {t("searchAllLink")}
                    </Link>
                  </p>
                ) : null}
                {filtered ? (
                  <p>
                    <Link
                      href={inboxHref({
                        view: query.view === "mine" || query.view === "unassigned" ? "inbox" : query.view,
                        website: query.website,
                      })}
                      className="support-link"
                    >
                      {query.q &&
                      !query.breaching &&
                      !query.assignee &&
                      !query.priority &&
                      !query.tag &&
                      !query.property &&
                      !query.branch
                        ? t("clearSearch")
                        : t("clearSearchFilters")}
                    </Link>
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="support-list-rows">
                {rows.map((row) => (
                  <div key={row.id} className="support-row-wrap" data-ticked={ticked.has(row.id) ? "true" : undefined}>
                    <label className="support-row-tick">
                      <input type="checkbox" checked={ticked.has(row.id)} onChange={(e) => tick(row.id, e.target.checked)} />
                      <span className="sr-only">{t("rowSelect", { reference: row.reference, name: row.visitorLabel })}</span>
                    </label>
                    <Link
                      href={inboxHref({ ...query, ticket: row.id })}
                      className="support-row"
                      aria-current={detail?.id === row.id ? "true" : undefined}
                      data-unread={row.unread ? "true" : undefined}
                    >
                      <Avatar name={row.visitorLabel} />
                      <span className="support-row-body">
                        <span className="support-row-top">
                          <span className="support-row-name">{row.visitorLabel}</span>
                          <span className="support-row-meta">
                            {row.when}
                            {row.unreadMessages > 0 ? (
                              <span className="support-unread-count">
                                <span aria-hidden="true">{row.unreadMessages > 99 ? "99+" : row.unreadMessages}</span>
                                <span className="sr-only">{t("unreadMessages", { count: row.unreadMessages })}</span>
                              </span>
                            ) : row.unread ? (
                              <span role="img" aria-label={t("unreadLabel")} className="support-unread-dot" />
                            ) : null}
                          </span>
                        </span>
                        <span className="support-row-subject">{row.subject}</span>
                        {row.preview !== row.subject ? <span className="support-row-preview">{row.preview}</span> : null}
                        <span className="support-row-meta">
                          <ChannelTag channel={row.channel} />
                          {websites.length > 1 ? (
                            <span className="support-prop">
                              {row.websiteArchived ? t("archivedName", { name: row.website }) : row.website}
                            </span>
                          ) : null}
                          {row.target ? (
                            <span className="support-target" data-state={row.target.state}>
                              {row.target.label}
                            </span>
                          ) : showStatus && row.status !== "OPEN" ? (
                            <span className="support-row-status">
                              {row.status === "PENDING" ? t("statusPending") : t("statusSolved")}
                            </span>
                          ) : null}
                          {row.snoozed ? (
                            <span className="support-row-status">{t("rowBackIn", { time: row.snoozed })}</span>
                          ) : null}
                          {/* Read out, and shown in the open conversation; the row itself stays short. */}
                          <span className="sr-only">
                            {t("rowSummary", {
                              reference: row.reference,
                              status:
                                row.status === "OPEN"
                                  ? t("statusOpen")
                                  : row.status === "PENDING"
                                    ? t("statusPending")
                                    : t("statusSolved"),
                              assigned:
                                row.assigned === "me"
                                  ? t("assignedYours")
                                  : row.assigned === "other"
                                    ? t("assignedOther")
                                    : t("assignedNone"),
                            })}
                          </span>
                        </span>
                      </span>
                    </Link>
                    <StarButton
                      websiteId={row.websiteId}
                      ticketId={row.id}
                      starred={row.starred}
                      subject={row.subject}
                      className="support-row-star"
                    />
                  </div>
                ))}
                {canShowMore ? (
                  <button
                    type="button"
                    className="shell-btn support-more"
                    onClick={() => router.push(inboxHref({ ...query, pages: (query.pages ?? 1) + 1 }), { scroll: false })}
                  >
                    {t("showMore")}
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </section>

        {detail ? (
          <TicketPane
            key={detail.id}
            websiteId={detail.websiteId}
            agentName={agentName}
            detail={detail}
            macros={macros}
            help={help}
            ai={ai}
            visitorTyping={visitorTyping}
            colleagueTyping={colleague}
            backHref={inboxHref({ ...query, ticket: null })}
            detailsOpen={wide ? !panelHidden : contextOpen}
            onToggleContext={toggleContext}
            onCloseContext={closeContext}
          />
        ) : (
          <section className="support-col support-thread support-empty" aria-label={t("threadLabel")}>
            {refused ? (
              <>
                <h2>{t("refusedTitle")}</h2>
                <p className="support-muted">{t("refusedBody")}</p>
                <Link href={inboxHref({ ...query, ticket: null })} className="shell-btn">
                  {t("refusedBack")}
                </Link>
              </>
            ) : (
              t("threadEmpty")
            )}
          </section>
        )}
      </div>
    </div>
  );
}
