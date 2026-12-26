import type { CrmContext } from "@/lib/access/context";
import type { Tx } from "@/lib/db";
import { DEFINITIONS } from "@/lib/records/definitions";
import type { Subject } from "@/lib/records/attached";

export type NotificationRow = {
  id: string;
  kind:
    | "assigned"
    | "mentioned"
    | "event_moved"
    | "event_cancelled"
    | "event_booked"
    | "feedback_due"
    | "valuation_wish"
    | "match_new"
    | "offer_expiring"
    | "offer_expired"
    | "sending_stopped"
    | "mail_not_sent"
    | "sending_failed"
    | "jobs_failed"
    | "rule_stopped"
    | "rule_note"
    | "enquiry_review"
    | "connection_failed"
    | "portal_still_public"
    | "worker_silent"
    | "review_ready"
    | "assistant_serious";
  recordType: string;
  recordLabel: string;
  href: string | null;
  by: string;
  at: string;
  read: boolean;
};

/** Kinds of records without a page of their own. */
const OTHER_PAGES: Record<string, (id: string) => string> = {
  event: (id) => `/calendar?event=${id}`,
  task: () => "/tasks",
  calendars: () => "/settings/calendars",
  mailbox: () => "/settings/mailboxes",
  mail_draft: () => "/mail?view=drafts",
  outbox: () => "/settings/outbox",
  jobs: () => "/settings/jobs",
  enquiry: () => "/leads/enquiries",
  intake: () => "/settings/enquiries",
  feed: (id) => `/settings/listings?source=${id}`,
  installation: () => "/settings/health",
  portal: () => "/settings/portals",
  review: () => "/support/review",
  rule: (id) => `/settings/automation?rule=${id}`,
};

/** Tells people about a record. Nobody is told about what they did themselves. */
export async function notify(
  db: Tx,
  workspaceId: string,
  by: { id: string | null; name: string },
  userIds: readonly (string | null | undefined)[],
  kind: NotificationRow["kind"],
  subject: Subject & { label: string },
): Promise<void> {
  const wanted = [...new Set(userIds)].filter((id): id is string => Boolean(id) && id !== by.id);
  if (!wanted.length) return;
  const { recordType, recordId, label } = subject;
  await db.notification.createMany({
    data: wanted.map((userId) => ({ workspaceId, userId, kind, recordType, recordId, recordLabel: label, byName: by.name })),
  });
}

export async function listNotifications({
  db,
  access,
}: Pick<CrmContext, "db" | "access">): Promise<{ unread: number; items: NotificationRow[] }> {
  const where = { userId: access.userId };
  const [unread, found] = await Promise.all([
    db.notification.count({ where: { ...where, readAt: null } }),
    db.notification.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30 }),
  ]);
  return {
    unread,
    items: found.map((entry) => {
      const definition = Object.values(DEFINITIONS).find(({ type }) => type === entry.recordType);
      return {
        id: entry.id,
        kind: entry.kind as NotificationRow["kind"],
        recordType: entry.recordType,
        recordLabel: entry.recordLabel,
        href: definition ? `/${definition.slug}/${entry.recordId}` : (OTHER_PAGES[entry.recordType]?.(entry.recordId) ?? null),
        by: entry.byName,
        at: entry.createdAt.toISOString(),
        read: entry.readAt !== null,
      };
    }),
  };
}

export async function markRead({ db, access }: Pick<CrmContext, "db" | "access">): Promise<void> {
  await db.notification.updateMany({ where: { userId: access.userId, readAt: null }, data: { readAt: new Date() } });
}
