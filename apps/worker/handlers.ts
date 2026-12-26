import { clearEspo } from "@/lib/moves/espocrm/connection";
import { clearMoves } from "@/lib/moves/moves";
import type { JobData, JobName } from "@/lib/queue/jobs";
import { mailEvent, remindDue, sendReminder } from "@/lib/calendar/mail";
import { forgetOldApiCalls } from "@/lib/api/keys";
import { forgetOldCalls } from "@/lib/apps/connections";
import { watchDeadlines } from "@/lib/deals/offers";
import { runMatching } from "@/lib/properties/matching";
import { runOutbox, sweepOutbox } from "@/lib/outbox/run";
import { cleanSignInFailures } from "@/lib/auth/lockout";
import { cleanSignInLog } from "@/lib/auth/log";
import { cleanSessions } from "@/lib/auth/sessions";
import { cleanAbandonedUploads, processFile } from "@/lib/files/upload";
import { beat } from "@/lib/operations/health";
import { runRetention } from "@/lib/operations/retention";
import { supportHandlers } from "@/lib/support-bot/worker";

export type Handlers = { [N in JobName]: (data: JobData[N], attempt: number) => Promise<unknown> };

export const handlers: Handlers = {
  "file.process": ({ workspaceId, fileId }) => processFile(workspaceId, fileId),
  "files.clean": () => cleanAbandonedUploads(),
  "event.mail": (data) => mailEvent(data),
  "events.remind": () => remindDue(),
  "event.reminder": ({ workspaceId, reminderId }) => sendReminder(workspaceId, reminderId),
  "offers.check": () => watchDeadlines(),
  "apps.calls-clean": () => Promise.all([forgetOldCalls(), forgetOldApiCalls()]),
  "match.run": ({ workspaceId, ...subject }) => runMatching(workspaceId, subject),
  ...supportHandlers,
  "outbox.run": ({ workspaceId }) => runOutbox(workspaceId),
  "outbox.sweep": () => sweepOutbox(),
  "channels.receive": async ({ workspaceId }) => (await import("@/lib/channels/receive")).workThroughNotices(workspaceId),
  "channels.sweep": async () => (await import("@/lib/channels/check")).sweepChannels(),
  "channels.check": async ({ workspaceId }) => (await import("@/lib/channels/check")).checkChannels(workspaceId),
  "webhooks.sweep": async () => (await import("@/lib/webhooks/record-events")).sweepDeliveries(),
  "rules.run": async ({ workspaceId }) => (await import("@/lib/automation/run")).runRules(workspaceId),
  "rules.sweep": async () => (await import("@/lib/automation/run")).sweepRules(),
  "intake.read": async ({ workspaceId }) => (await import("@/lib/intake/receive")).readEnquiries(workspaceId),
  "intake.sweep": async () => (await import("@/lib/intake/receive")).sweepIntake(),
  "intake.clean": async () => (await import("@/lib/intake/receive")).forgetEnquiries(),
  "listings.run": async (data) => void (await (await import("@/lib/listings/run")).runSource(data)),
  "listings.photos": async (data) => (await import("@/lib/listings/pictures")).fetchPhotos(data),
  "listings.sweep": async () => (await import("@/lib/listings/run")).sweepSources(),
  "listings.clean": async () => (await import("@/lib/listings/run")).forgetRaw(),
  "moves.espo": async (data) => (await import("@/lib/moves/espocrm/run")).runEspo(data),
  "demo.clean": async () => void (await (await import("@/lib/demo/database")).removeEnded()),
  "moves.sweep": async () => (await import("@/lib/moves/espocrm/run")).sweepEspo(),
  "calendar.sync": async ({ workspaceId, userId }) =>
    (await import("@/lib/calendar/outside/sync")).syncPerson(workspaceId, userId),
  "calendar.sweep": async () => (await import("@/lib/calendar/outside/accounts")).sweepCalendars(),
  "portals.sync": async ({ workspaceId }) => (await import("@/lib/portals/sync")).syncPortals(workspaceId),
  "portals.compare": async () => (await import("@/lib/portals/compare")).comparePortals(),
  "mailbox.sync": async ({ workspaceId, mailboxId }) => (await import("@/lib/mailbox/sync")).syncMailbox(workspaceId, mailboxId),
  "mailbox.sweep": async () => (await import("@/lib/mailbox/sync")).sweepMailboxes(),
  "results.summary": async () => (await import("@/lib/results/monthly")).sendMonthlySummaries(),
  "health.check": () => beat(),
  "retention.run": async () => {
    await clearMoves();
    await clearEspo();
    await runRetention();
  },
  "sign-in.clean": () => Promise.all([cleanSignInFailures(), cleanSignInLog(), cleanSessions()]),
};
