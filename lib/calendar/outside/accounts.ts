import { createHash, randomBytes } from "node:crypto";
import type { OutsideAccount } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import {
  appOf,
  clientOf,
  giveBack,
  isProvider,
  OutsideCalendarError,
  PROVIDERS,
  gives,
  redeem,
  renew,
  signInAddress,
  type Access,
  type CalendarClient,
  type Deps,
  type Provider,
  type Purpose,
  type Tokens,
} from "@/lib/calendar/outside/providers";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import { enqueue } from "@/lib/queue/jobs";
import { keepMailbox, type NewMailbox } from "@/lib/mailbox/accounts";
import { encrypt, readSecret } from "@/lib/security/encrypt";

/** A person's own Google and Microsoft accounts. Nobody else sees or changes them, admins included. */

type By = Pick<CrmContext, "workspaceId" | "access">;
type Connecting = By & Pick<CrmContext, "actor">;
export const accessPurpose = (workspaceId: string, userId: string) => `outside-account:${workspaceId}:${userId}`;

// ------------------------------------------------------------------------------------------------ Access

/** Access that is renewed when it runs out, and kept. */
export function keepAccess(account: OutsideAccount, deps: Deps = {}): Access {
  const { workspaceId, userId, provider } = account;
  if (!isProvider(provider)) throw new OutsideCalendarError("refused", "This account has no such service.");
  const purpose = accessPurpose(workspaceId, userId);
  const saved = readSecret(account.access, purpose);
  let tokens = saved ? (JSON.parse(saved) as Tokens) : null;
  return {
    async token(fresh) {
      if (!tokens) throw new OutsideCalendarError("access", "The saved access cannot be read.");
      if (!fresh && tokens.expiresAt > Date.now() + 60_000) return tokens.access;
      const app = appOf(provider);
      if (!app) throw new OutsideCalendarError("down", "This installation has no app for this provider any more.");
      const before = account.access;
      tokens = await renew(app, tokens.refresh, deps);
      // An account that was disconnected or connected again in the meantime keeps what it has now.
      account.access = encrypt(JSON.stringify(tokens), purpose);
      await workspaceDb(workspaceId).outsideAccount.updateMany({
        where: { id: account.id, access: before },
        data: { access: account.access },
      });
      return tokens.access;
    },
  };
}

export function openAccount(account: OutsideAccount, deps: Deps = {}): CalendarClient {
  if (!isProvider(account.provider)) throw new OutsideCalendarError("refused", "This account has no calendar.");
  return clientOf(account.provider, keepAccess(account, deps), deps);
}

// ------------------------------------------------------------------------------------------------ Connecting

const MINUTES = 15;
export const CONNECT_COOKIE = "invizo_connect";
const COOKIE_PURPOSE = "connect-account";
type Started = {
  state: string;
  verifier: string;
  provider: Provider;
  purpose: Purpose;
  mailbox: NewMailbox | null;
  workspaceId: string;
  userId: string;
  until: number;
};

export const connectInput = z.object({ provider: z.enum(PROVIDERS) });

/** The provider's page to go to, and what to keep in the browser until the person comes back. */
export async function beginConnect(
  by: By,
  provider: Provider,
  mailbox: NewMailbox | null = null,
): Promise<{ url: string; keep: string }> {
  const purpose: Purpose = mailbox ? "mail" : "calendar";
  // The new access replaces the old one of the same account, so it asks again for what that one is used for.
  const other = mailbox ? { calendar: true } : { mail: true };
  const more = await workspaceDb(by.workspaceId).outsideAccount.count({
    where: { workspaceId: by.workspaceId, userId: by.access.userId, provider, brokenAt: null, ...other },
  });
  const app = appOf(provider, more ? ["calendar", "mail"] : [purpose]);
  if (!app) throw conflict("not_set_up", "This service is not set up on this installation.");
  const started: Started = {
    state: randomBytes(24).toString("base64url"),
    verifier: randomBytes(48).toString("base64url"),
    ...{ provider, purpose, mailbox },
    ...{ workspaceId: by.workspaceId, userId: by.access.userId, until: Date.now() + MINUTES * 60_000 },
  };
  const challenge = createHash("sha256").update(started.verifier).digest("base64url");
  return {
    url: signInAddress(provider, app, started.state, challenge),
    keep: encrypt(JSON.stringify(started), COOKIE_PURPOSE),
  };
}

/** What a sign-in was started for, to know which page to go back to. */
export function connectPurpose(kept: string | undefined): Purpose {
  const text = readSecret(kept, COOKIE_PURPOSE);
  return text && (JSON.parse(text) as Started).purpose === "mail" ? "mail" : "calendar";
}

/** Back from the provider. Only the browser, person and workspace that started may finish. */
export async function finishConnect(
  by: Connecting,
  provider: string,
  given: { code: string | null; state: string | null; kept: string | undefined },
  deps: Deps = {},
): Promise<void> {
  const text = readSecret(given.kept, COOKIE_PURPOSE);
  const started = text ? (JSON.parse(text) as Started) : null;
  const { workspaceId } = by;
  const { userId } = by.access;
  if (
    !started ||
    !given.code ||
    started.state !== given.state ||
    started.provider !== provider ||
    started.workspaceId !== workspaceId ||
    started.userId !== userId ||
    started.until < Date.now()
  )
    throw conflict("not_started_here", "This connection was not started here, or it took too long.");
  const app = appOf(started.provider);
  if (!app) throw conflict("not_set_up", "This service is not set up on this installation.");
  const { tokens, address, granted } = await redeem(started.provider, app, given.code, started.verifier, deps);
  const used = await workspaceDb(workspaceId).outsideAccount.findFirst({
    where: { workspaceId, userId, provider: started.provider, address },
    select: { calendar: true, mail: true },
  });
  // People can untick single rights on the provider's page.
  const needed = (["calendar", "mail"] as const).filter((purpose) => purpose === started.purpose || used?.[purpose]);
  if (!needed.every((purpose) => gives(started.provider, granted, purpose)))
    throw new OutsideCalendarError("refused", "Not every right was given.");
  if (started.mailbox) {
    const access = encrypt(JSON.stringify(tokens), accessPurpose(workspaceId, userId));
    return keepMailbox(by, { provider: started.provider, address, access }, started.mailbox);
  }
  const calendars = await clientOf(started.provider, { token: async () => tokens.access }, deps).calendars();
  const access = encrypt(JSON.stringify(tokens), accessPurpose(workspaceId, userId));
  await workspaceTx(workspaceId, async (db) => {
    const works = { access, calendar: true, brokenAt: null, brokenReason: null };
    const account = await db.outsideAccount.upsert({
      where: { workspaceId_userId_provider_address: { workspaceId, userId, provider: started.provider, address } },
      create: { workspaceId, userId, provider: started.provider, address, ...works },
      update: works,
    });
    const known = await db.outsideCalendar.findMany({ where: { userId } });
    const mine = known.filter((calendar) => calendar.accountId === account.id);
    const target = known.some((calendar) => calendar.target);
    for (const { id, name, primary, writable } of calendars) {
      const before = mine.find((calendar) => calendar.outsideId === id);
      if (before) await db.outsideCalendar.update({ where: { id: before.id }, data: { name, writable } });
      else
        await db.outsideCalendar.create({
          data: {
            ...{ workspaceId, accountId: account.id, userId, outsideId: id, name, writable },
            blocks: primary && !mine.length,
            target: primary && writable && !target,
          },
        });
    }
    const ids = calendars.map((calendar) => calendar.id);
    await db.outsideCalendar.deleteMany({ where: { accountId: account.id, outsideId: { notIn: ids } } });
  });
  await syncSoon(workspaceId, [userId]);
}

// ------------------------------------------------------------------------------------------------ The settings page

export type CalendarsView = {
  providers: { id: Provider; ready: boolean }[];
  accounts: {
    id: string;
    provider: Provider;
    address: string;
    broken: boolean;
    calendars: {
      id: string;
      name: string;
      blocks: boolean;
      target: boolean;
      writable: boolean;
      checkedAt: string | null;
      failing: boolean;
    }[];
  }[];
};

export async function readCalendars(by: By): Promise<CalendarsView> {
  const accounts = await workspaceDb(by.workspaceId).outsideAccount.findMany({
    where: { workspaceId: by.workspaceId, userId: by.access.userId, calendar: true },
    orderBy: { createdAt: "asc" },
    include: { calendars: { orderBy: { name: "asc" } } },
  });
  return {
    providers: PROVIDERS.map((id) => ({ id, ready: appOf(id) !== null })),
    accounts: accounts.map((account) => ({
      id: account.id,
      provider: account.provider as Provider,
      address: account.address,
      broken: account.brokenAt !== null,
      calendars: account.calendars.map(({ id, name, blocks, target, writable, checkedAt, error }) => ({
        ...{ id, name, blocks, target, writable, checkedAt: checkedAt?.toISOString() ?? null, failing: error !== null },
      })),
    })),
  };
}

export const calendarChange = z.object({ blocks: z.boolean().optional(), target: z.boolean().optional() });

export async function changeCalendar(by: By, id: string, input: z.infer<typeof calendarChange>): Promise<void> {
  const { userId } = by.access;
  await workspaceTx(by.workspaceId, async (db) => {
    const calendar = await db.outsideCalendar.findFirst({ where: { id, userId } });
    if (!calendar) throw notFound("This calendar");
    if (input.target && !calendar.writable) throw invalid("Events cannot be written to this calendar.");
    if (input.target) await db.outsideCalendar.updateMany({ where: { userId, target: true }, data: { target: false } });
    await db.outsideCalendar.update({ where: { id }, data: input });
    if (input.blocks === false) await db.busyTime.deleteMany({ where: { calendarId: id } });
  });
  await syncSoon(by.workspaceId, [userId]);
}

/** Events that were written outside stay there; nothing is read or written from now on. */
export async function disconnectAccount(by: By, id: string, deps: Deps = {}): Promise<void> {
  const { userId } = by.access;
  const account = await workspaceTx(by.workspaceId, async (db) => {
    const found = await db.outsideAccount.findFirst({ where: { id, userId, calendar: true }, include: { calendars: true } });
    if (!found) throw notFound("This account");
    const calendarIds = found.calendars.map((calendar) => calendar.id);
    await db.eventCopy.deleteMany({ where: { calendarId: { in: calendarIds } } });
    if (await db.mailbox.count({ where: { accountId: id } })) {
      // The mailbox of the same account stays connected.
      await db.outsideCalendar.deleteMany({ where: { id: { in: calendarIds } } });
      await db.outsideAccount.update({ where: { id }, data: { calendar: false } });
    } else await db.outsideAccount.delete({ where: { id } });
    return found;
  });
  if (account.mail) return;
  const saved = readSecret(account.access, accessPurpose(by.workspaceId, userId));
  if (saved && isProvider(account.provider)) await giveBack(account.provider, JSON.parse(saved) as Tokens, deps);
}

// ------------------------------------------------------------------------------------------------ Waking the worker

const wake = (workspaceId: string, userId: string) =>
  enqueue(
    "calendar.sync",
    { workspaceId, userId },
    { jobId: `calendar-${workspaceId}-${userId}`, attempts: 1, removeOnFail: true },
  );

/** After a change here, so that it is in the outside calendar within seconds. A lost wake-up is made good by the sweep. */
export async function syncSoon(workspaceId: string, userIds: readonly string[]): Promise<void> {
  try {
    const found = await workspaceDb(workspaceId).outsideAccount.findMany({
      where: { workspaceId, userId: { in: [...userIds] }, calendar: true, brokenAt: null },
      select: { userId: true },
      distinct: ["userId"],
    });
    for (const { userId } of found) await wake(workspaceId, userId);
  } catch (error) {
    console.warn("[calendar] could not wake the worker", error instanceof Error ? error.message.slice(0, 200) : "");
  }
}

export async function sweepCalendars(): Promise<void> {
  const accounts = await systemDb().outsideAccount.findMany({
    where: { calendar: true, brokenAt: null },
    select: { workspaceId: true, userId: true },
    distinct: ["workspaceId", "userId"],
  });
  for (const { workspaceId, userId } of accounts) await wake(workspaceId, userId);
}
