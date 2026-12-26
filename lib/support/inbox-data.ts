import { websiteCodes } from "@/lib/support/website-codes";
import { formatReference } from "@/lib/support/reference";
import { workspaceDb } from "@/lib/db";
import { supportRules } from "@/lib/support/effective-settings";
import { macrosFor } from "@/lib/support/settings";
import { markTicketNotificationsRead } from "@/lib/support/notifications";
import { propertyCards } from "@/lib/properties/cards";
import { filesOf } from "@/lib/support/attachments";
import { relativeTime, visitorName } from "@/lib/support/format";
import { lineState } from "@/lib/channels/reply";
import type {
  InboxAi,
  InboxChannel,
  InboxDetail,
  InboxHelp,
  InboxMacro,
  InboxQuery,
  InboxRow,
  InboxTeammate,
} from "@/lib/support/inbox-types";
import { supportPeople, type SupportWebsite } from "@/lib/support/websites";
import {
  businessMinutesBetween,
  firstReplyStatus,
  formatMinutesLeft,
  resolutionStatus,
  type BusinessHours,
  type FirstReplyTargets,
} from "@/lib/support/targets";
import { ESCALATED_TAG, PASSED_ON, canClose, canHandle, type SupportPermissions } from "@/lib/support/permissions";
import { scopeWhere, tenantWhere, type InboxScope } from "@/lib/support/tenant";
import { visitorPresent } from "@/lib/support/typing";
import { listCollections, suggestArticles } from "@/lib/support/help";
import { teamText } from "@/lib/support/languages";
import { conversationTranslation, messageTranslation } from "@/lib/support/inbox-translation";
import { botMeta } from "@/lib/support-bot/runtime";
import { countSpoken, summaryView } from "@/lib/support-bot/assist";
import { aiConsent, listProviders } from "@/lib/ai/providers";
import { HELD_BY_FLOW, type RunState, type RunStatus } from "@/lib/support-flows/record";
import { plainText } from "@/lib/support/markdown";
import {
  countViews,
  getTicket,
  juniorWhere,
  listTickets,
  ticketTenant,
  TicketNotFoundError,
  unreadMessageCounts,
  unreadTicketIds,
} from "@/lib/support/tickets";

/** The note a conversation was passed on with, until someone answers the visitor. The person who wrote it needs no reminder. */
function passedOnNote(
  messages: { authorType: string; authorUserId: string | null; body: string }[],
  tags: string[],
  userId: string,
) {
  if (!tags.includes(ESCALATED_TAG)) return null;
  const waiting = messages.slice(messages.findLastIndex((message) => message.authorType === "AGENT") + 1);
  const note = waiting.findLast((message) => message.authorType === "NOTE" && PASSED_ON.test(message.body));
  return note && note.authorUserId !== userId ? note.body : null;
}

const flowOf = (status: string, state: RunState): InboxDetail["flow"] => ({
  name: state.name,
  status: status as RunStatus,
  entries: state.log.map((entry) =>
    "chose" in entry ? { label: "Chose", value: entry.chose } : { label: entry.asked, value: entry.answered },
  ),
});

/** The same person on the other channels: by the linked contact or lead, or by the phone number. */
async function elsewhereOf(
  workspaceId: string,
  ticket: { id: string; channel: InboxChannel; contactId: string | null; leadId: string | null; requesterPhone: string | null },
  reader: { junior: boolean; userId: string },
) {
  const same = [
    ...(ticket.contactId ? [{ contactId: ticket.contactId }] : []),
    ...(ticket.leadId ? [{ leadId: ticket.leadId }] : []),
    ...(ticket.requesterPhone ? [{ requesterPhone: ticket.requesterPhone }] : []),
  ];
  if (!same.length) return [];
  return workspaceDb(workspaceId).supportTicket.findMany({
    where: {
      ...{ workspaceId, id: { not: ticket.id }, channel: { not: ticket.channel }, isSpam: false },
      AND: [{ OR: same }, juniorWhere(reader.junior, reader.userId)],
    },
    orderBy: { lastActivityAt: "desc" },
    distinct: ["channel"],
    select: { id: true, channel: true, websiteId: true, number: true },
  });
}

class HiddenConversation extends Error {}

type TargetCell = { state: "replied" | "ok" | "breaching" | "breached"; label: string } | null;

function targetCell(
  ticket: { createdAt: Date; firstResponseAt: Date | null; priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; status: string },
  targets: FirstReplyTargets,
  hours: BusinessHours,
  now: Date,
): TargetCell {
  if (ticket.status === "SOLVED") return null;
  const result = firstReplyStatus({
    createdAt: ticket.createdAt,
    firstResponseAt: ticket.firstResponseAt,
    priority: ticket.priority,
    now,
    targets,
    hours,
  });
  if (result.state === "replied") return null;
  if (result.state !== "breached") return { state: result.state, label: `Reply due in ${formatMinutesLeft(result.minutesLeft)}` };
  const late = Math.round(businessMinutesBetween(ticket.createdAt, now, hours) - result.targetMinutes);
  return { state: result.state, label: late > 0 ? `Late by ${formatMinutesLeft(late)}` : "Reply due now" };
}

/** "40 min", "3 h" or "2 days" until a snooze ends. Clock time is left to the browser, which knows the member's time zone. */
export function snoozeLeft(until: Date, now: Date) {
  const minutes = Math.max(1, Math.round((until.getTime() - now.getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
}

function resolutionCell(
  ticket: { createdAt: Date; solvedAt: Date | null; priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; status: string },
  targets: FirstReplyTargets,
  hours: BusinessHours,
  now: Date,
): InboxDetail["resolution"] {
  const solvedAt = ticket.status === "SOLVED" ? (ticket.solvedAt ?? now) : null;
  const result = resolutionStatus({ createdAt: ticket.createdAt, solvedAt, priority: ticket.priority, now, targets, hours });
  const over = Math.round(result.usedMinutes - result.targetMinutes);
  const label =
    result.state === "solved_on_time"
      ? `Solved in ${formatMinutesLeft(Math.max(1, Math.round(result.usedMinutes)))}, within the target`
      : result.state === "solved_late"
        ? `Solved in ${formatMinutesLeft(Math.round(result.usedMinutes))}, ${formatMinutesLeft(Math.max(1, over))} past the target`
        : result.state === "overdue"
          ? over > 0
            ? `Past the target by ${formatMinutesLeft(over)}`
            : "Due now"
          : `Due in ${formatMinutesLeft(Math.round(result.minutesLeft))}`;
  return { state: result.state, label };
}

function summaryOf(stored: unknown, spoken: number, now: Date): InboxDetail["summary"] {
  const view = summaryView(stored, spoken);
  return view ? { ...view, when: relativeTime(new Date(view.writtenAt), now) } : null;
}

/**
 * The list and counts cover the websites in `scope`. The open conversation is found by id in any website of
 * the workspace, and everything about it (saved replies, targets, hours, help center) comes from its own website.
 */
/** Rows of one page; "Show more" asks for the list again with one page more, so live refreshes keep everything shown. */
const PAGE_ROWS = 40;
export const MAX_PAGES = 10;

export async function loadInboxPage(
  scope: InboxScope,
  websites: readonly SupportWebsite[],
  userId: string,
  query: InboxQuery,
  permissions: SupportPermissions,
) {
  const db = workspaceDb(scope.workspaceId);
  const junior = !permissions.handleAny;
  const now = new Date();
  const websiteOf = new Map(websites.map((website) => [website.id, website]));
  // One query for the reply targets and hours of every website, since each row is judged by its own.
  const rulesOf = await supportRules(
    scope.workspaceId,
    websites.map((website) => website.id),
  );
  const held = new Set(
    (
      await db.supportTicket.findMany({
        where: { workspaceId: scope.workspaceId, status: { not: "SOLVED" }, ...HELD_BY_FLOW },
        select: { id: true },
      })
    ).map((t) => t.id),
  );
  const cellOf = (ticket: Parameters<typeof targetCell>[0] & { id: string; websiteId: number }) =>
    held.has(ticket.id) ? null : targetCell(ticket, rulesOf(ticket.websiteId).targets, rulesOf(ticket.websiteId).hours, now);
  const tenant = query.ticket ? await ticketTenant(scope.workspaceId, query.ticket) : null;
  // The help card follows the open conversation; with none open it shows only when one website is in view.
  const helpWebsiteId = tenant?.websiteId ?? (scope.websiteIds.length === 1 ? scope.websiteIds[0] : null);
  const helpTenant = helpWebsiteId ? { workspaceId: scope.workspaceId, websiteId: helpWebsiteId } : null;

  const codes = await websiteCodes(scope.workspaceId);
  const [providers, consent] = await Promise.all([listProviders(scope.workspaceId), aiConsent(scope.workspaceId)]);
  const ai: InboxAi = { provider: providers.length > 0, consent };
  // Bulk assignment to someone else is for members who may assign others; everyone can still take conversations themselves.
  const team: InboxTeammate[] = permissions.assignOthers
    ? (
        await db.membership.findMany({
          where: { ...supportPeople(scope.workspaceId), userId: { not: userId } },
          select: { user: { select: { id: true, name: true, email: true } } },
          take: 200,
        })
      ).map((m) => ({ id: m.user.id, name: m.user.name ?? m.user.email ?? "Teammate" }))
    : [];
  const [counts, listed, macros, unreadIds, waiting, site, collections, bot] = await Promise.all([
    countViews(scope, userId, junior),
    listTickets(scope, {
      view: query.view,
      userId,
      filters: {
        search: query.q || undefined,
        assigneeId: (permissions.viewWorkload && query.assignee) || undefined,
        priority: query.priority ?? undefined,
        tag: query.tag ?? undefined,
        propertyId: query.property ?? undefined,
        branchId: query.branch ?? undefined,
      },
      junior,
      limit: query.breaching ? 100 : PAGE_ROWS * (query.pages ?? 1),
    }),
    tenant ? macrosFor(tenant) : [],
    unreadTicketIds(scope, userId),
    // Unanswered conversations, to count the ones already past their reply target.
    db.supportTicket.findMany({
      where: { ...scopeWhere(scope), isSpam: false, status: { not: "SOLVED" }, firstResponseAt: null },
      select: { id: true, websiteId: true, createdAt: true, firstResponseAt: true, priority: true, status: true },
      take: 500,
    }),
    helpTenant
      ? db.website.findUnique({
          where: { id: helpTenant.websiteId },
          select: { slug: true, archivedAt: true, workspace: { select: { slug: true } } },
        })
      : null,
    helpTenant ? listCollections(helpTenant, { publishedOnly: true }) : [],
    tenant ? db.supportBot.findUnique({ where: { websiteId: tenant.websiteId }, select: { enabled: true } }) : null,
  ]);
  const botLive = Boolean(bot?.enabled);
  const late = waiting.filter((t) => cellOf(t)?.state === "breached").map((t) => t.id);
  const attention = new Set([...unreadIds, ...late]).size;
  // An archived website's public help center is not served, so its links are not offered either.
  const helpBase =
    site?.workspace && !site.archivedAt
      ? `/help/${encodeURIComponent(site.workspace.slug)}/${encodeURIComponent(site.slug)}`
      : null;
  const help: InboxHelp | null = helpTenant
    ? {
        websiteId: helpTenant.websiteId,
        canManage: permissions.editHelp,
        base: helpBase,
        collections: collections.map((c) => ({ id: c.id, title: c.title, slug: c.slug, count: c.articles.length })),
      }
    : null;

  const ids = listed.tickets.map((t) => t.id);
  const [reads, lastMessages, fresh] = await Promise.all([
    db.supportReadState.findMany({
      where: { workspaceId: scope.workspaceId, userId, ticketId: { in: ids } },
      select: { ticketId: true, readAt: true, favorite: true },
    }),
    ids.length
      ? db.$queryRaw<{ ticketId: string; body: string }[]>`
          SELECT DISTINCT ON ("ticketId") "ticketId", COALESCE(CASE WHEN "translation"->>'status' = 'done' THEN "translation"->>'text' END, "body") AS "body" FROM "SupportMessage"
          WHERE "workspaceId" = ${scope.workspaceId} AND "ticketId" = ANY(${ids})
          ORDER BY "ticketId", "createdAt" DESC`
      : Promise.resolve([]),
    unreadMessageCounts(scope.workspaceId, userId, ids),
  ]);
  const readAt = new Map(reads.map((r) => [r.ticketId, r.readAt]));
  const starredIds = new Set(reads.filter((r) => r.favorite).map((r) => r.ticketId));
  const preview = new Map(lastMessages.map((m) => [m.ticketId, m.body]));

  let rows: InboxRow[] = listed.tickets.map((t) => {
    const cell = cellOf(t);
    const seen = readAt.get(t.id);
    const unread = t.id !== query.ticket && t.lastMessageAuthor === "VISITOR" && (!seen || seen < t.lastActivityAt);
    return {
      id: t.id,
      websiteId: t.websiteId,
      channel: t.channel,
      starred: starredIds.has(t.id),
      website: websiteOf.get(t.websiteId)?.name ?? "Unknown website",
      websiteArchived: websiteOf.get(t.websiteId)?.archived ?? false,
      number: t.number,
      reference: formatReference(codes.get(t.websiteId), t.number),
      subject: t.translatedSubject ?? t.subject,
      visitorLabel: visitorName(t),
      status: t.status,
      preview: plainText(preview.get(t.id) ?? "", 120),
      when: relativeTime(t.lastActivityAt, now),
      unread,
      unreadMessages: unread ? (fresh.get(t.id) ?? 0) : 0,
      assigned: t.assigneeId ? (t.assigneeId === userId ? "me" : "other") : null,
      target: cell,
      snoozed: t.snoozedUntil && t.snoozedUntil > now && t.status !== "SOLVED" ? snoozeLeft(t.snoozedUntil, now) : null,
    };
  });
  if (query.breaching) rows = rows.filter((r) => r.target && (r.target.state === "breaching" || r.target.state === "breached"));
  let detail: InboxDetail | null = null;
  /** The conversation exists, and this member may not see it. */
  let refused = false;
  if (query.ticket && tenant) {
    try {
      const { ticket, messages } = await getTicket(tenant, query.ticket);
      if (!canHandle(permissions, userId, ticket)) throw new HiddenConversation();
      const lastVisitor = messages.findLast((m) => m.authorType === "VISITOR");
      const lastVisitorMessage = lastVisitor ? teamText(lastVisitor.body, lastVisitor.translation) : "";
      const translating = await conversationTranslation(tenant, ticket);
      const [suggestions, identity, rating, cards] = await Promise.all([
        // The strip belongs to the bot: with the bot off, or nothing to match, there is nothing to suggest.
        botLive && helpBase && lastVisitorMessage.trim() ? suggestArticles(tenant, lastVisitorMessage.slice(0, 200)) : [],
        ticket.visitorKey
          ? db.supportIdentity.findUnique({
              where: { websiteId_userKey: { websiteId: tenant.websiteId, userKey: ticket.visitorKey } },
              select: { userId: true, verified: true, attributes: true },
            })
          : null,
        db.supportRating.findUnique({ where: { ticketId: ticket.id }, select: { value: true, comment: true } }),
        propertyCards(
          db,
          messages.flatMap((m) => m.propertyIds),
        ),
      ]);
      const line = await lineState(db, ticket, now);
      const [sent, account, elsewhere] = await Promise.all([
        line
          ? db.outboxMessage.findMany({
              where: { ticketId: ticket.id, supportMessageId: { not: null } },
              select: { supportMessageId: true, status: true, error: true },
            })
          : [],
        line ? db.channelAccount.findFirst({ select: { gapFrom: true, gapTo: true } }) : null,
        elsewhereOf(tenant.workspaceId, ticket, { junior, userId }),
      ]);
      const deliveryOf = new Map(sent.map((row) => [row.supportMessageId, { state: row.status, reason: row.error }]));
      const run = await db.supportFlowRun.findFirst({
        where: { ticketId: ticket.id, ...tenantWhere(tenant) },
        select: { status: true, state: true },
      });
      const [starRow, members, responsible] = await Promise.all([
        db.supportReadState.findUnique({
          where: { userId_ticketId: { userId, ticketId: ticket.id } },
          select: { favorite: true },
        }),
        db.membership.findMany({
          where: supportPeople(tenant.workspaceId),
          select: { user: { select: { id: true, name: true, email: true } } },
        }),
        db.supportWebsiteMember.findMany({ where: { websiteId: tenant.websiteId }, select: { userId: true } }),
      ]);
      const responsibleIds = new Set(responsible.map((row) => row.userId));
      const memberName = (m: (typeof members)[number]) => m.user.name ?? m.user.email ?? "Teammate";
      const website = websiteOf.get(tenant.websiteId);
      const authorIds = [...new Set(messages.map((m) => m.authorUserId).filter((v): v is string => Boolean(v)))];
      const people = authorIds.length
        ? await db.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true, email: true } })
        : [];
      const nameOf = new Map(people.map((p) => [p.id, p.name ?? p.email ?? "Agent"]));
      const visitorLabel = visitorName(ticket);
      const assigneeName =
        ticket.assigneeId && ticket.assigneeId !== userId
          ? (members.find((m) => m.user.id === ticket.assigneeId)?.user.name ?? "another agent")
          : null;
      detail = {
        websiteId: tenant.websiteId,
        website: {
          id: tenant.websiteId,
          name: website?.name ?? "Unknown website",
          archived: website?.archived ?? false,
          responsible: members.filter((m) => responsibleIds.has(m.user.id)).map(memberName),
        },
        assigneeName,
        assigneeId: ticket.assigneeId,
        line: line && {
          ...line,
          gap:
            account?.gapFrom && account.gapTo ? { from: account.gapFrom.toISOString(), to: account.gapTo.toISOString() } : null,
        },
        elsewhere: elsewhere.map((row) => ({
          ...{ id: row.id, channel: row.channel, reference: formatReference(codes.get(row.websiteId), row.number) },
        })),
        reach: {
          here: await visitorPresent(tenant.workspaceId, ticket.id, now),
          email: ticket.requesterEmail,
          sent: ticket.awayEmailState as InboxDetail["reach"]["sent"],
        },
        access: {
          canClose: canClose(permissions, userId, ticket),
          canAssignOthers: permissions.assignOthers,
          canEscalate: permissions.escalate,
        },
        id: ticket.id,
        number: ticket.number,
        reference: formatReference(codes.get(tenant.websiteId), ticket.number),
        subject: ticket.translatedSubject ?? ticket.subject,
        originalSubject: ticket.translatedSubject ? ticket.subject : null,
        translation: translating,
        status: ticket.status,
        priority: ticket.priority,
        assigned: ticket.assigneeId ? (ticket.assigneeId === userId ? "me" : "other") : null,
        starred: starRow?.favorite ?? false,
        teammates: members
          .filter((m) => m.user.id !== userId)
          .map((m) => ({ id: m.user.id, name: memberName(m), responsible: responsibleIds.has(m.user.id) }))
          .sort((a, b) => Number(b.responsible) - Number(a.responsible)),
        visitorLabel,
        requesterName: ticket.requesterName,
        requesterEmail: ticket.requesterEmail,
        requesterPhone: ticket.requesterPhone,
        page: ticket.page,
        propertyId: ticket.propertyId,
        personId: ticket.contactId ?? ticket.leadId,
        tags: ticket.tags,
        flow: run ? flowOf(run.status, run.state as unknown as RunState) : null,
        createdAt: ticket.createdAt.toISOString(),
        firstResponseAt: ticket.firstResponseAt?.toISOString() ?? null,
        dueAt: ticket.dueAt?.toISOString() ?? null,
        identity: identity
          ? {
              userId: identity.userId,
              verified: identity.verified,
              attributes: Object.entries((identity.attributes as Record<string, unknown> | null) ?? {}).map(([key, value]) => ({
                key,
                value: String(value),
              })),
            }
          : null,
        rating: rating ? { value: rating.value as "happy" | "neutral" | "unhappy", comment: rating.comment } : null,
        suggested: suggestions.map((hit) => ({ id: hit.id, title: hit.title, path: `${helpBase}/articles/${hit.slug}` })),
        target: cellOf(ticket),
        snoozed:
          ticket.snoozedUntil && ticket.snoozedUntil > now && ticket.status !== "SOLVED"
            ? { left: snoozeLeft(ticket.snoozedUntil, now), until: ticket.snoozedUntil.toISOString() }
            : null,
        passedOn: passedOnNote(messages, ticket.tags, userId),
        resolution: resolutionCell(ticket, rulesOf(tenant.websiteId).resolution, rulesOf(tenant.websiteId).hours, now),
        summary: summaryOf(ticket.summary, ticket.summary ? await countSpoken(tenant, ticket.id) : 0, now),
        messages: messages.map((m) => ({
          id: m.id,
          authorType: m.authorType,
          authorUserId: m.authorType === "VISITOR" ? null : (m.authorUserId ?? null),
          authorName:
            m.authorType === "VISITOR"
              ? visitorLabel
              : m.authorType === "SYSTEM"
                ? botMeta(m.attachments)
                  ? "Chatbot"
                  : "System"
                : m.authorType === "NOTE" && !m.authorUserId
                  ? "System"
                  : (nameOf.get(m.authorUserId ?? "") ?? "Agent"),
          body: teamText(m.body, m.translation),
          at: m.createdAt.toISOString(),
          translation: messageTranslation(m, translating),
          time: relativeTime(m.createdAt, now),
          files: filesOf(m.attachments).map((f, i) => ({
            name: f.name,
            href: `/api/support/tickets/${ticket.id}/attachments/${m.id}?websiteId=${tenant.websiteId}&file=${i}`,
          })),
          homes: m.propertyIds.map((id) => cards.get(id)!),
          threadId: m.threadId,
          delivery: deliveryOf.get(m.id) ?? null,
          changed: (m.attachments as { changed?: "edited" | "withdrawn" } | null)?.changed ?? null,
        })),
      };
      await db.supportReadState.upsert({
        where: { userId_ticketId: { userId, ticketId: ticket.id } },
        create: { ...tenantWhere(tenant), userId, ticketId: ticket.id },
        update: { readAt: now },
      });
      await markTicketNotificationsRead(tenant.workspaceId, userId, ticket.id);
    } catch (error) {
      if (error instanceof HiddenConversation) refused = true;
      else if (!(error instanceof TicketNotFoundError)) throw error;
    }
  }
  return {
    counts,
    rows,
    more: Boolean(listed.nextCursor),
    detail,
    macros: macros as InboxMacro[],
    attention,
    help,
    ai,
    team,
    refused,
  };
}
