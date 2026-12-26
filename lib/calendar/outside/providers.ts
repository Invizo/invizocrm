import { outsideFetch } from "@/lib/security/outside";
import { appAddress } from "@/lib/settings/address";
import { settings } from "@/lib/settings/env";

/**
 * Google Calendar and Microsoft 365 behind one interface. Nothing outside this file knows which of them it is. Signing
 * in and single requests are shared with the mailboxes in `lib/mailbox`.
 */

export const PROVIDERS = ["google", "microsoft"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_NAMES: Record<Provider, string> = { google: "Google Calendar", microsoft: "Outlook" };
export const isProvider = (value: string): value is Provider => (PROVIDERS as readonly string[]).includes(value);

/**
 * access: the person must connect again. refused: this one request is not allowed. gone: there is no such event or
 * calendar any more. changed: somebody changed it since we read it. down: try again later.
 */
export type OutsideProblem = "access" | "refused" | "gone" | "changed" | "down";
export class OutsideCalendarError extends Error {
  constructor(
    readonly kind: OutsideProblem,
    message: string,
  ) {
    super(message);
    this.name = "OutsideCalendarError";
  }
}

export type Tokens = { access: string; refresh: string; expiresAt: number };
export type OutsideCalendarInfo = { id: string; name: string; primary: boolean; writable: boolean };
/** A moment, or a whole day without a time zone. */
export type OutsideTime = { at: Date } | { day: string };
export type OutsideEvent = {
  id: string;
  version: string;
  start: OutsideTime;
  end: OutsideTime;
  /** False when it is marked as free, was declined, or is only a note about where someone works. */
  busy: boolean;
  /** Written by this product. */
  ours: boolean;
  changedAt: Date;
};
export type OwnEvent = { key: string; title: string; place: string | null; note: string; startsAt: Date; endsAt: Date };
export type Written = { id: string; version: string };

export type CalendarClient = {
  calendars(): Promise<OutsideCalendarInfo[]>;
  /** Every event in a stretch of time, with repeated ones written out one by one. */
  events(calendarId: string, from: Date, to: Date): Promise<OutsideEvent[]>;
  event(calendarId: string, id: string): Promise<OutsideEvent | null>;
  /** The same `key` never makes a second event. */
  create(calendarId: string, event: OwnEvent): Promise<Written>;
  update(calendarId: string, id: string, version: string | null, event: OwnEvent): Promise<Written>;
  remove(calendarId: string, id: string): Promise<void>;
};

export type Deps = { fetch?: typeof fetch };
const MOST_BYTES = 10_000_000;
const send = (deps: Deps, most = MOST_BYTES): typeof fetch =>
  deps.fetch ?? ((input, init) => outsideFetch(input as string | URL | Request, init, most));

// ------------------------------------------------------------------------------------------------ Signing in

type App = { id: string; secret: string; authorize: string; token: string; scope: string; extra: Record<string, string> };

/** What an account is connected for. Each asks for its own rights only. */
export type Purpose = "calendar" | "mail";
const RIGHTS: Record<Provider, Record<Purpose, string[]>> = {
  google: {
    calendar: [
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    ],
    mail: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"],
  },
  microsoft: { calendar: ["Calendars.ReadWrite"], mail: ["Mail.Read", "Mail.Send"] },
};
const SIGN_IN: Record<Provider, string[]> = {
  google: ["openid", "email"],
  microsoft: ["openid", "email", "offline_access", "User.Read"],
};

/** Microsoft names its rights with or without the address of the service in front. */
export function gives(provider: Provider, granted: string, purpose: Purpose): boolean {
  const short = (right: string) => right.toLowerCase().replace("https://graph.microsoft.com/", "");
  const has = new Set(granted.split(/\s+/).map(short));
  return RIGHTS[provider][purpose].every((right) => has.has(short(right)));
}

/** Null while the operator of the installation has not registered an app with this provider. */
export function appOf(provider: Provider, purposes: readonly Purpose[] = ["calendar"]): App | null {
  const env = settings();
  const scope = [...SIGN_IN[provider], ...purposes.flatMap((purpose) => RIGHTS[provider][purpose])].join(" ");
  if (provider === "google") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
    return {
      id: env.GOOGLE_CLIENT_ID,
      secret: env.GOOGLE_CLIENT_SECRET,
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      scope,
      extra: { access_type: "offline", prompt: "consent select_account" },
    };
  }
  if (!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET) return null;
  const base = `https://login.microsoftonline.com/${encodeURIComponent(env.MICROSOFT_TENANT)}/oauth2/v2.0`;
  return {
    id: env.MICROSOFT_CLIENT_ID,
    secret: env.MICROSOFT_CLIENT_SECRET,
    authorize: `${base}/authorize`,
    token: `${base}/token`,
    scope,
    extra: { prompt: "select_account" },
  };
}

const returnAddress = (provider: Provider) => appAddress(`/api/connect/${provider}/callback`);

export function signInAddress(provider: Provider, app: App, state: string, challenge: string): string {
  const url = new URL(app.authorize);
  const query = {
    client_id: app.id,
    redirect_uri: returnAddress(provider),
    response_type: "code",
    scope: app.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...app.extra,
  };
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
}

async function askTokens(app: App, fields: Record<string, string>, deps: Deps) {
  let response: Response;
  try {
    response = await send(deps)(app.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ client_id: app.id, client_secret: app.secret, ...fields }).toString(),
    });
  } catch {
    throw new OutsideCalendarError("down", "The sign-in service did not answer.");
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.ok && typeof body?.access_token === "string") return body as { access_token: string } & Record<string, unknown>;
  // Only these two mean that the person has to sign in again. Anything else is the installation or the provider.
  const again = ["invalid_grant", "interaction_required"].includes(String(body?.error));
  throw new OutsideCalendarError(again ? "access" : "down", `The sign-in service answered ${response.status}.`);
}

const expiry = (seconds: unknown) => Date.now() + (Number(seconds) || 3600) * 1000;

/** What the return address was called with becomes lasting access, and the address of the account. */
export async function redeem(
  provider: Provider,
  app: App,
  code: string,
  verifier: string,
  deps: Deps = {},
): Promise<{ tokens: Tokens; address: string; granted: string }> {
  const body = await askTokens(
    app,
    { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: returnAddress(provider) },
    deps,
  );
  if (typeof body.refresh_token !== "string") throw new OutsideCalendarError("refused", "No lasting access was given.");
  const tokens = { access: body.access_token, refresh: body.refresh_token, expiresAt: expiry(body.expires_in) };
  const about = await send(deps)(
    provider === "google"
      ? "https://openidconnect.googleapis.com/v1/userinfo"
      : "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName",
    { headers: { authorization: `Bearer ${tokens.access}` } },
  );
  const person = (await about.json().catch(() => ({}))) as { email?: string; mail?: string; userPrincipalName?: string };
  const address = person.email ?? person.mail ?? person.userPrincipalName;
  if (!about.ok || !address) throw new OutsideCalendarError("down", "The account could not be read.");
  return { tokens, address, granted: String(body.scope ?? "") };
}

export async function renew(app: App, refresh: string, deps: Deps = {}): Promise<Tokens> {
  const body = await askTokens(app, { grant_type: "refresh_token", refresh_token: refresh }, deps);
  return {
    access: body.access_token,
    refresh: typeof body.refresh_token === "string" ? body.refresh_token : refresh,
    expiresAt: expiry(body.expires_in),
  };
}

/** Google can take access back when asked. Microsoft offers this only to the person, in their account. */
export async function giveBack(provider: Provider, tokens: Tokens, deps: Deps = {}): Promise<void> {
  if (provider !== "google") return;
  await send(deps)("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: tokens.refresh }).toString(),
  }).catch(() => undefined);
}

// ------------------------------------------------------------------------------------------------ Requests

export type Access = { token: (fresh: boolean) => Promise<string> };
type Call = {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is, with the content type from `headers`. */
  raw?: string | Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
  /** The answer as bytes instead of JSON. */
  bytes?: boolean;
};

/** One request with the person's access. An access that was refused is renewed once. */
export function caller(base: string, access: Access, deps: Deps, most = MOST_BYTES) {
  const origin = new URL(base).origin;
  return async function call<T>(path: string, request: Call = {}, again = true): Promise<T> {
    const { method = "GET", body, raw, headers, bytes } = request;
    const url = path.startsWith("https://") ? path : `${base}${path}`;
    if (new URL(url).origin !== origin) throw new OutsideCalendarError("down", "The answer named another server.");
    let response: Response;
    const authorization = `Bearer ${await access.token(!again)}`;
    try {
      response = await send(deps, most)(url, {
        method,
        headers: {
          accept: "application/json",
          ...(body !== undefined && { "content-type": "application/json" }),
          ...headers,
          authorization,
        },
        ...(raw !== undefined ? { body: raw } : body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch {
      throw new OutsideCalendarError("down", "The service did not answer.");
    }
    if (response.ok) {
      if (bytes) return Buffer.from(await response.arrayBuffer()) as T;
      const answer = await response.text();
      return (answer ? JSON.parse(answer) : null) as T;
    }
    const text = (await response.text().catch(() => "")).slice(0, 4000);
    if (response.status === 401) {
      if (again) return call<T>(path, request, false);
      throw new OutsideCalendarError("access", "The access is no longer accepted.");
    }
    const words = `The service answered ${response.status}.`;
    if (response.status === 404 || response.status === 410) throw new OutsideCalendarError("gone", words);
    if (response.status === 409 || response.status === 412) throw new OutsideCalendarError("changed", words);
    if (response.status === 403 && !/rateLimit|quota/i.test(text)) throw new OutsideCalendarError("refused", words);
    if (response.status === 400) throw new OutsideCalendarError("refused", words);
    throw new OutsideCalendarError("down", words);
  };
}

const orNull = async <T>(work: Promise<T>): Promise<T | null> => {
  try {
    return await work;
  } catch (error) {
    if (error instanceof OutsideCalendarError && error.kind === "gone") return null;
    throw error;
  }
};
/** Longer lists than this are not a person's calendar. */
const MOST_PAGES = 40;

// ------------------------------------------------------------------------------------------------ Google

type GoogleTime = { date?: string; dateTime?: string };
type GoogleEvent = {
  id: string;
  etag: string;
  status?: string;
  updated: string;
  start?: GoogleTime;
  end?: GoogleTime;
  transparency?: string;
  eventType?: string;
  attendees?: { self?: boolean; responseStatus?: string }[];
  extendedProperties?: { private?: Record<string, string> };
};

function google(access: Access, deps: Deps): CalendarClient {
  const call = caller("https://www.googleapis.com/calendar/v3", access, deps);
  const at = (calendarId: string, id?: string) =>
    `/calendars/${encodeURIComponent(calendarId)}/events${id ? `/${encodeURIComponent(id)}` : ""}`;
  const time = (value?: GoogleTime): OutsideTime | null =>
    value?.dateTime ? { at: new Date(value.dateTime) } : value?.date ? { day: value.date } : null;
  const read = (event: GoogleEvent): OutsideEvent | null => {
    const [start, end] = [time(event.start), time(event.end)];
    if (event.status === "cancelled" || !start || !end) return null;
    const declined = event.attendees?.some((guest) => guest.self && guest.responseStatus === "declined");
    return {
      ...{ id: event.id, version: event.etag, start, end, changedAt: new Date(event.updated) },
      busy: event.transparency !== "transparent" && !declined && event.eventType !== "workingLocation",
      ours: Boolean(event.extendedProperties?.private?.invizo),
    };
  };
  const shape = (event: OwnEvent) => ({
    summary: event.title,
    location: event.place ?? "",
    description: event.note,
    start: { dateTime: event.startsAt.toISOString() },
    end: { dateTime: event.endsAt.toISOString() },
    extendedProperties: { private: { invizo: event.key } },
  });
  return {
    async calendars() {
      const found: OutsideCalendarInfo[] = [];
      let page = "";
      for (let index = 0; index < MOST_PAGES; index++) {
        const body = await call<{
          items?: { id: string; summary?: string; summaryOverride?: string; primary?: boolean; accessRole?: string }[];
          nextPageToken?: string;
        }>(`/users/me/calendarList?maxResults=250${page && `&pageToken=${encodeURIComponent(page)}`}`);
        for (const item of body.items ?? [])
          found.push({
            id: item.id,
            name: item.summaryOverride ?? item.summary ?? item.id,
            primary: Boolean(item.primary),
            writable: ["owner", "writer"].includes(item.accessRole ?? ""),
          });
        if (!(page = body.nextPageToken ?? "")) return found;
      }
      return found;
    },
    async events(calendarId, from, to) {
      const found: OutsideEvent[] = [];
      let page = "";
      for (let index = 0; index < MOST_PAGES; index++) {
        const query = new URLSearchParams({
          ...{ singleEvents: "true", maxResults: "2500", timeMin: from.toISOString(), timeMax: to.toISOString() },
          ...(page && { pageToken: page }),
        });
        const body = await call<{ items?: GoogleEvent[]; nextPageToken?: string }>(`${at(calendarId)}?${query}`);
        for (const item of body.items ?? []) {
          const event = read(item);
          if (event) found.push(event);
        }
        if (!(page = body.nextPageToken ?? "")) return found;
      }
      throw new OutsideCalendarError("refused", "This calendar holds too many events.");
    },
    async event(calendarId, id) {
      const found = await orNull(call<GoogleEvent>(at(calendarId, id)));
      return found && read(found);
    },
    async create(calendarId, event) {
      const id = event.key;
      try {
        const made = await call<GoogleEvent>(`${at(calendarId)}?sendUpdates=none`, {
          method: "POST",
          body: { id, ...shape(event) },
        });
        return { id: made.id, version: made.etag };
      } catch (error) {
        // It was written before, and the answer never reached us.
        if (error instanceof OutsideCalendarError && error.kind === "changed") return this.update(calendarId, id, null, event);
        throw error;
      }
    },
    async update(calendarId, id, version, event) {
      const saved = await call<GoogleEvent>(`${at(calendarId, id)}?sendUpdates=none`, {
        method: "PATCH",
        body: shape(event),
        headers: version ? { "if-match": version } : {},
      });
      return { id: saved.id, version: saved.etag };
    },
    async remove(calendarId, id) {
      await orNull(call(`${at(calendarId, id)}?sendUpdates=none`, { method: "DELETE" }));
    },
  };
}

// ------------------------------------------------------------------------------------------------ Microsoft

type GraphEvent = {
  id: string;
  changeKey: string;
  start: { dateTime: string };
  end: { dateTime: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  showAs?: string;
  lastModifiedDateTime: string;
  responseStatus?: { response?: string };
};

function microsoft(access: Access, deps: Deps): CalendarClient {
  const call = caller("https://graph.microsoft.com/v1.0", access, deps);
  /** Times in UTC, and ids that stay when the person moves something to another folder. */
  const headers = { prefer: 'outlook.timezone="UTC", IdType="ImmutableId"' };
  const fields = "$select=id,changeKey,start,end,isAllDay,isCancelled,showAs,lastModifiedDateTime,responseStatus";
  const at = (calendarId: string) => `/me/calendars/${encodeURIComponent(calendarId)}`;
  const time = (value: string, whole?: boolean): OutsideTime =>
    whole ? { day: value.slice(0, 10) } : { at: new Date(`${value.slice(0, 19)}Z`) };
  const read = (event: GraphEvent): OutsideEvent | null =>
    event.isCancelled
      ? null
      : {
          ...{ id: event.id, version: event.changeKey, changedAt: new Date(event.lastModifiedDateTime), ours: false },
          start: time(event.start.dateTime, event.isAllDay),
          end: time(event.end.dateTime, event.isAllDay),
          busy: ["busy", "tentative", "oof"].includes(event.showAs ?? "busy") && event.responseStatus?.response !== "declined",
        };
  const shape = (event: OwnEvent) => ({
    subject: event.title,
    location: { displayName: event.place ?? "" },
    body: { contentType: "text", content: event.note },
    start: { dateTime: event.startsAt.toISOString().slice(0, 19), timeZone: "UTC" },
    end: { dateTime: event.endsAt.toISOString().slice(0, 19), timeZone: "UTC" },
  });
  return {
    async calendars() {
      const found: OutsideCalendarInfo[] = [];
      let next: string | undefined = "/me/calendars?$top=100&$select=id,name,isDefaultCalendar,canEdit";
      for (let index = 0; next && index < MOST_PAGES; index++) {
        const body: {
          value: { id: string; name: string; isDefaultCalendar?: boolean; canEdit?: boolean }[];
          "@odata.nextLink"?: string;
        } = await call(next, { headers });
        for (const item of body.value)
          found.push({
            ...{ id: item.id, name: item.name, primary: Boolean(item.isDefaultCalendar), writable: Boolean(item.canEdit) },
          });
        next = body["@odata.nextLink"];
      }
      return found;
    },
    async events(calendarId, from, to) {
      const found: OutsideEvent[] = [];
      const query = `startDateTime=${from.toISOString()}&endDateTime=${to.toISOString()}&$top=500&${fields}`;
      let next: string | undefined = `${at(calendarId)}/calendarView?${query}`;
      for (let index = 0; next; index++) {
        if (index >= MOST_PAGES) throw new OutsideCalendarError("refused", "This calendar holds too many events.");
        const body: { value: GraphEvent[]; "@odata.nextLink"?: string } = await call(next, { headers });
        for (const item of body.value) {
          const event = read(item);
          if (event) found.push(event);
        }
        next = body["@odata.nextLink"];
      }
      return found;
    },
    async event(calendarId, id) {
      const found = await orNull(call<GraphEvent>(`${at(calendarId)}/events/${encodeURIComponent(id)}?${fields}`, { headers }));
      return found && read(found);
    },
    async create(calendarId, event) {
      const made = await call<GraphEvent>(`${at(calendarId)}/events`, {
        ...{ method: "POST", headers },
        body: { ...shape(event), showAs: "busy", transactionId: event.key },
      });
      return { id: made.id, version: made.changeKey };
    },
    async update(calendarId, id, _version, event) {
      const saved = await call<GraphEvent>(`${at(calendarId)}/events/${encodeURIComponent(id)}`, {
        ...{ method: "PATCH", headers, body: shape(event) },
      });
      return { id: saved.id, version: saved.changeKey };
    },
    async remove(calendarId, id) {
      await orNull(call(`${at(calendarId)}/events/${encodeURIComponent(id)}`, { method: "DELETE", headers }));
    },
  };
}

export const clientOf = (provider: Provider, access: Access, deps: Deps = {}): CalendarClient =>
  provider === "google" ? google(access, deps) : microsoft(access, deps);
