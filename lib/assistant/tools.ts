/**
 * What the model may do in a conversation. It names a home, a day or a wish; who is speaking, which workspace this is
 * and whether something may happen come from the server. Looking things up happens at once. Booking and calling back
 * only prepare a question, which the visitor answers.
 */
import { z } from "zod";
import type { Act, OfferedTimes } from "@/lib/assistant/acts";
import { homeFilter, getProperty, searchProperties, type FoundHome, type HomeFacts } from "@/lib/assistant/skills/homes";
import {
  blockNumber,
  callbackInput,
  contactInput,
  HANDOVER_REASONS,
  handOverInput,
  leadInput,
  requestCallback,
  saveLead,
  whoIsIt,
  type HandOverReason,
  type Needs,
} from "@/lib/assistant/skills/people";
import type { Talk } from "@/lib/assistant/skills/talk";
import {
  bookValuation,
  canMoveValuation,
  cancelValuation,
  listValuationTimes,
  MOST_VALUATIONS,
  moveValuation,
  otherValuationTimes,
  ownerHomeInput,
  ownValuation,
  saveValuationWish,
  valuationTime,
} from "@/lib/assistant/skills/valuations";
import {
  bookViewing,
  listFreeTimes,
  MOST_VIEWINGS,
  timesInput,
  viewingTime,
  type FreeTimes,
} from "@/lib/assistant/skills/viewings";
import type { ModelTool, ModelTools } from "@/lib/ai/model";
import { clockOf, isDay, localTime, minutesOf, momentOf } from "@/lib/calendar/time";
import { addressLine, hasValuers } from "@/lib/calendar/valuers";
import { workspaceDb } from "@/lib/db";
import { propertyCards } from "@/lib/properties/cards";
import { LIVE } from "@/lib/properties/rules";
import { LEAD_WANTS, PROPERTY_TYPES, PURPOSES } from "@/lib/records/definitions";
import type { Tenant } from "@/lib/support/tenant";

/** Something an answer can rest on: a passage of the help content, a home, or what a tool just returned. */
export type Source = {
  /** The same key keeps its number, however often it is looked up. */ key: string;
  heading: string;
  body: string;
  link: string | null;
  home?: string;
};

export class Sources {
  readonly list: Source[] = [];

  /** The number the model uses for this source. */
  add(source: Source): number {
    const at = this.list.findIndex((known) => known.key === source.key);
    if (at < 0) return this.list.push(source);
    // Looked up again in more detail: what was said about it before still counts.
    if (!this.list[at].body.includes(source.body)) this.list[at].body += `\n${source.body}`;
    return at + 1;
  }
}

/** What waits for the visitor's yes: the values are stored with the question and nothing from the model is used later. */
export type Asked = {
  key: "book_viewing" | "request_callback" | "book_valuation" | "move_valuation" | "cancel_valuation";
  values: Record<string, string>;
  act: Act;
};
export type Waiting = { key: string; values: Record<string, unknown> };

export type Skills = {
  tools: ModelTools;
  /** What the model should know about this conversation. Never the details of the visitor, only whether they are known. */
  context: string[];
  /** Homes that came from a search: the ones an answer uses are shown as cards. */
  found: Set<string>;
  outcome: {
    ask?: Asked;
    /** Already carried out, for a visitor who said yes in a sentence of their own. */
    act?: Act;
    times?: OfferedTimes;
    /** The home or, for a valuation, the address the times are for. */
    timesAt?: string;
    handOver?: { reason: HandOverReason; summary: string };
  };
};

const MOST_CALLS = 6;
const text = (description: string) => ({ type: "string", description });
const number = (description: string) => ({ type: "number", description });
const texts = (description: string, options?: readonly string[]) => ({
  ...{ type: "array", description },
  items: { type: "string", ...(options && { enum: options }) },
});
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ModelTool => ({
  ...{ name, description },
  schema: { type: "object", additionalProperties: false, properties, required },
});
const HOME = text("The id of a home, as it stands in a source or a tool result.");
const PERSON = {
  name: text("The visitor's name, only when they gave it."),
  email: text("Their email address, only when they gave it."),
  phone: text("Their phone number, only when they gave it."),
};

const HOME_TOOLS = [
  tool(
    "search_homes",
    "Searches the homes that are for sale or to rent now. Returns up to five that fit, or the closest ones and how they differ. Use it whenever someone looks for a home, and again when they change what they want. Pass everything they asked for so far, not only the latest wish.",
    {
      purpose: { type: "string", enum: PURPOSES, description: "SALE to buy, RENT to rent." },
      places: texts("Areas, cities, postal codes or landmarks they named, each on its own. Any one of them is enough."),
      types: texts("Kinds of home they named.", PROPERTY_TYPES),
      priceMin: number("Lowest price. For a home to rent, a month."),
      priceMax: number("Highest price. For a home to rent, a month."),
      bedroomsMin: number("Fewest bedrooms."),
      bathroomsMin: number("Fewest bathrooms."),
      sizeMin: number("Smallest size, in the unit of the workspace."),
      sizeMax: number("Largest size, in the unit of the workspace."),
      features: texts("Things it must have, for example a garden or a lift."),
      except: texts("Ids of homes they have seen already, when they ask for other ones."),
    },
  ),
  tool(
    "get_home",
    "Everything that is published about one home. Use it for a question about a particular home.",
    { home: HOME },
    ["home"],
  ),
  tool(
    "find_times",
    "Free times to view a home, from the calendar of its agent. The visitor sees them as buttons under your reply, so do not list them again.",
    {
      home: HOME,
      from: text("First day to look at, as YYYY-MM-DD. Leave it out for the next days."),
      days: number("How many days to look at, 1 to 14. Seven when left out."),
    },
    ["home"],
  ),
];
const BOOK = tool(
  "book_viewing",
  "Prepares a viewing at a day and time the visitor chose. It answers what is still missing. When everything is there, the system itself asks the visitor to confirm; nothing is booked before their yes.",
  {
    home: HOME,
    day: text("The day, as YYYY-MM-DD."),
    time: text("The time on the clock where the home is, as HH:MM in 24 hours."),
    ...PERSON,
    confirmed: {
      type: "boolean",
      description: "True only when the system asked to confirm this same home and time and the visitor's latest message agrees.",
    },
  },
  ["home", "day", "time"],
);
const DAY = text("The day, as YYYY-MM-DD.");
const CLOCK = text("The time on the clock, as HH:MM in 24 hours.");
const OWNER_HOME = {
  street: text("Street and number of the owner's home, as they said it."),
  place: text("Postal code, district and town of the home, as they said them."),
  type: { type: "string", enum: PROPERTY_TYPES, description: "The kind of home, only when they said it." },
};
const VALUATION_TIMES = tool(
  "find_valuation_times",
  "For an owner who wants to sell or let their home, or asks what it is worth. Free times for a visit by a colleague who values homes at that address. The visitor sees them as buttons under your reply, so do not list them again. You never say what their home is worth, what it could sell or let for, or what a sale would cost them.",
  {
    ...OWNER_HOME,
    from: text("First day to look at, as YYYY-MM-DD. Leave it out for the next days."),
    days: number("How many days to look at, 1 to 14. Seven when left out."),
  },
  ["street", "place"],
);
const VALUATION_CHANGES = [
  tool(
    "book_valuation",
    "Prepares a valuation visit at a day and time the owner chose. It answers what is still missing. When everything is there, the system itself asks the owner to confirm the address, the time and their details; nothing is booked before their yes. For an address where no visit can be offered, call it without a day and a time: it saves their wish and tells a colleague.",
    {
      ...OWNER_HOME,
      reason: {
        type: "string",
        enum: ["sell", "let"],
        description: "Whether they want to sell or to let, only when they said it.",
      },
      about: text("What they said about the home, in their words."),
      timeline: text("When they want to sell or let, in their words."),
      day: DAY,
      time: CLOCK,
      ...PERSON,
      confirmed: {
        type: "boolean",
        description:
          "True only when the system asked to confirm this same address and time and the visitor's latest message agrees.",
      },
    },
    ["street", "place"],
  ),
  tool(
    "change_valuation",
    "For an owner who wants to move or cancel a valuation visit that is booked. The system checks that the booking is theirs by the email address or phone number it was booked with; a name or an address is not enough. Nothing changes before their yes.",
    {
      action: { type: "string", enum: ["move", "cancel"], description: "What they want." },
      email: text("The email address they say the visit was booked with."),
      phone: text("The phone number they say the visit was booked with."),
      day: text("To move: the new day, as YYYY-MM-DD."),
      time: text("To move: the new time on the clock, as HH:MM in 24 hours."),
      confirmed: {
        type: "boolean",
        description: "True only when the system asked to confirm this same change and the visitor's latest message agrees.",
      },
    },
    ["action"],
  ),
];
const PEOPLE_TOOLS = [
  tool(
    "save_contact",
    "Saves who the visitor is and what they look for, so an agent can follow up. Call it as soon as you know a name and an email address or phone number, and again when they tell you more. Write what they said, not what you conclude.",
    {
      ...PERSON,
      wants: { type: "string", enum: LEAD_WANTS, description: "What they want to do." },
      budget: number("Their budget, when they gave one."),
      areas: texts("Areas they are interested in."),
      timeline: text("When they want to move, in their words."),
      message: text("What they are looking for, in their words."),
    },
  ),
  tool("request_callback", "For a visitor who wants to be called. The system itself asks them to confirm the number.", {
    ...PERSON,
    wanted: text("When they want the call, in their words."),
    reason: text("What it is about, in a few words."),
  }),
  tool("do_not_call", "For a visitor who does not want to be called, now or ever again. Their number is blocked at once.", {
    phone: PERSON.phone,
  }),
];
const PASS_ON = tool(
  "pass_to_team",
  "Passes the conversation to a person. Use it when the visitor asks for one, and for complaints, offers and the price someone would accept, contract terms, legal questions, and requests about their personal data.",
  {
    reason: { type: "string", enum: HANDOVER_REASONS, description: "Why it needs a person." },
    summary: text("What the visitor wants, in at most three sentences, for the person who takes over."),
  },
  ["reason", "summary"],
);

const MISSING: Record<Needs["needs"][number], string> = {
  name: "their name",
  contact: "an email address or a phone number",
  phone: "a phone number",
  email: "an email address",
};
const askFor = ({ needs, wrong }: Needs) =>
  wrong
    ? `The ${wrong === "phone" ? "phone number" : "email address"} they gave is not valid. Ask for it again.`
    : `Still missing: ${needs.map((need) => MISSING[need]).join(", ")}. Ask for that one thing only.`;
const NOT_OPEN = {
  not_available: "This home does not exist or is no longer available. Say so, and offer to look for others.",
  no_agent: "Viewings of this home cannot be booked here. Offer to pass the conversation to a person.",
};
const WISH = "For that, call book_valuation without a day and a time, with their name and an email address or phone number.";
const ELSEWHERE = {
  outside:
    "No visit can be offered at this address: it is outside the areas the company works in. Say so, and offer that a colleague gets in touch.",
  kind: "No visit can be offered for this kind of home at this address. Say so, and offer that a colleague gets in touch.",
};
const NO_VISIT = {
  nobody: "Valuation visits cannot be booked here. Offer to pass the conversation to a person.",
  outside: `${ELSEWHERE.outside} ${WISH}`,
  kind: `${ELSEWHERE.kind} ${WISH}`,
};
const TEST = "This is a test of the chatbot. Nothing is saved, booked or passed on.";

export const titleOf = (home: Pick<HomeFacts, "street" | "area" | "city" | "listingNumber">) =>
  [home.street, home.area, home.city].filter(Boolean).join(", ") || home.listingNumber || "This home";

export function priceWords(home: Pick<HomeFacts, "price" | "currency" | "purpose">): string {
  if (home.price === null) return "price on request";
  const price = new Intl.NumberFormat("en", { style: "currency", currency: home.currency, maximumFractionDigits: 2 });
  return `${price.format(Number(home.price)).replace(/\.00$/, "")}${home.purpose === "RENT" ? " a month" : ""}`;
}

function factsOf(home: FoundHome["home"]): string {
  const rooms = (count: number | null, one: string) => count !== null && `${count} ${one}${count === 1 ? "" : "s"}`;
  return [
    `id ${home.id}`,
    home.purpose === "RENT" ? "to rent" : "for sale",
    home.status === "UNDER_OFFER" && "under offer",
    priceWords(home),
    home.type,
    rooms(home.bedrooms, "bedroom"),
    rooms(home.bathrooms, "bathroom"),
    home.interiorSize !== null && `${home.interiorSize} ${home.areaUnit}`,
    home.features.length > 0 && `has ${home.features.slice(0, 15).join(", ")}`,
  ]
    .filter(Boolean)
    .join(" | ");
}

const LONGEST_DESCRIPTION = 1500;
function detailsOf(home: HomeFacts): string {
  const facts = [
    home.listingNumber && `listing number ${home.listingNumber}`,
    home.postalCode && `postal code ${home.postalCode}`,
    home.lotSize !== null && `lot ${home.lotSize} ${home.areaUnit}`,
    home.floor !== null && `floor ${home.floor}`,
    home.yearBuilt !== null && `built in ${home.yearBuilt}`,
    home.energyRating && `energy rating ${home.energyRating}`,
  ].filter(Boolean);
  return [factsOf(home), facts.join(" | "), home.description?.slice(0, LONGEST_DESCRIPTION)].filter(Boolean).join("\n");
}

const WEEKDAY = new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" });
/** "2026-12-28 10:00 (Monday)" on the clock of the home: what the model reads and writes back. */
export function clockAt(time: Date | string, timeZone: string): string {
  const { day, minutes } = localTime(new Date(time), timeZone);
  return `${day} ${clockOf(minutes)} (${WEEKDAY.format(new Date(`${day}T00:00:00Z`))})`;
}

/** Does what the visitor agreed to and says how it went. Used for the button, a typed yes, and a yes in other words. */
export async function carryOut(
  talk: Talk,
  asked: Pick<Asked, "values"> & { key: string },
  { consentText, requestKey }: { consentText: string; requestKey: string },
): Promise<{ ok: boolean; act: Act; times?: OfferedTimes }> {
  if (asked.key === "book_valuation" || asked.key === "move_valuation" || asked.key === "cancel_valuation")
    return carryOutVisit(talk, asked);
  const { propertyId, start, home: _home, ...given } = asked.values;
  if (asked.key === "request_callback") {
    const called = await requestCallback(talk, given, { consentText, requestKey });
    if (!called.done) return { ok: false, act: { kind: "failed" } };
    return { ok: true, act: { kind: "callback", state: "asked", phone: called.phone } };
  }
  const booked = await bookViewing(talk, { ...given, propertyId, start: new Date(start) });
  if (booked.done) {
    const { timeZone, email, moved } = booked;
    const at = { home: titleOf(booked.home), start: booked.start.toISOString(), timeZone };
    return { ok: true, act: { kind: "viewing", state: moved ? "moved" : "booked", ...at, email } };
  }
  if (!("reason" in booked)) return { ok: false, act: { kind: "failed" } };
  if (booked.reason === "too_many") return { ok: false, act: { kind: "viewing", state: "tooMany", most: MOST_VIEWINGS } };
  if (booked.reason !== "taken") return { ok: false, act: { kind: "viewing", state: "gone" } };
  const times = { propertyId, timeZone: booked.timeZone, times: booked.times.map((time) => time.toISOString()) };
  const others = booked.times.length > 0;
  return { ok: false, act: { kind: "viewing", state: "taken", others }, ...(others && { times }) };
}

/** The same for a valuation visit: booking it, moving it, cancelling it. */
async function carryOutVisit(
  talk: Talk,
  { key, values }: Pick<Asked, "values"> & { key: string },
): Promise<{ ok: boolean; act: Act; times?: OfferedTimes }> {
  const failed = { ok: false, act: { kind: "failed" as const } };
  const taken = (timeZone: string, found: Date[]) => {
    const times = { visit: "valuation" as const, timeZone, times: found.map((time) => time.toISOString()) };
    const others = found.length > 0;
    return { ok: false, act: { kind: "valuation" as const, state: "taken" as const, others }, ...(others && { times }) };
  };
  if (key === "book_valuation") {
    const { start, ...given } = values;
    const booked = await bookValuation(talk, { ...given, start: new Date(start) } as Parameters<typeof bookValuation>[1]);
    if (booked.done) {
      const at = { address: booked.address, start: booked.start.toISOString(), timeZone: booked.timeZone };
      return { ok: true, act: { kind: "valuation", state: booked.moved ? "moved" : "booked", ...at, email: booked.email } };
    }
    if (!("reason" in booked)) return failed;
    if (booked.reason === "too_many") return { ok: false, act: { kind: "valuation", state: "tooMany", most: MOST_VALUATIONS } };
    if (booked.reason === "taken") return taken(booked.timeZone, booked.times);
    // The people who value homes changed between the question and the yes. The wish is saved and a person was told.
    return { ok: false, act: { kind: "valuation", state: "outside" } };
  }
  const changed =
    key === "move_valuation"
      ? await moveValuation(talk, values.eventId, new Date(values.start))
      : await cancelValuation(talk, values.eventId);
  if (changed.done) {
    const at = { address: changed.address, start: changed.start.toISOString(), timeZone: changed.timeZone };
    if (key === "cancel_valuation") return { ok: true, act: { kind: "valuation", state: "cancelled", ...at } };
    return { ok: true, act: { kind: "valuation", state: "moved", ...at, email: changed.email } };
  }
  return changed.reason === "taken" ? taken(changed.timeZone, changed.times) : failed;
}

const clock = z.string().refine((value) => minutesOf(value) !== null);
const visitInput = contactInput.extend(ownerHomeInput.shape).extend({
  day: z.string().refine(isDay).nullish(),
  time: clock.nullish(),
  confirmed: z.boolean().nullish(),
});
const visitTimesInput = ownerHomeInput
  .pick({ street: true, place: true, type: true })
  .extend({ from: timesInput.shape.from, days: timesInput.shape.days });
const changeInput = z.object({
  action: z.enum(["move", "cancel"]),
  email: z.string().trim().max(200).nullish(),
  phone: z.string().trim().max(60).nullish(),
  day: z.string().refine(isDay).nullish(),
  time: clock.nullish(),
  confirmed: z.boolean().nullish(),
});

const bookInput = contactInput.extend({
  home: z.string().max(40),
  day: z.string().refine(isDay),
  time: z.string().refine((value) => minutesOf(value) !== null),
  confirmed: z.boolean().nullish(),
});
const homeInput = z.object({ home: z.string().max(40) });

export async function openSkills(
  tenant: Tenant,
  sources: Sources,
  {
    talk,
    waiting = null,
    readOnly = false,
    now = new Date(),
  }: {
    /** Null while the team tests the chatbot: everything can be looked up and nothing happens. */
    talk: Talk | null;
    /** The question that was open when this message came. */
    waiting?: (Waiting & { id: string; consentText: string }) | null;
    /** Opened from an emailed link, which proves an inbox and not a person. */
    readOnly?: boolean;
    now?: Date;
  },
): Promise<Skills> {
  const { workspaceId } = tenant;
  const db = workspaceDb(workspaceId);
  const outcome: Skills["outcome"] = {};
  const found = new Set<string>();
  const [workspace, homes, valuers, ticket] = await Promise.all([
    db.workspace.findFirstOrThrow({ select: { name: true, currency: true, areaUnit: true, timeZone: true } }),
    db.property.findFirst({ where: { status: { in: [...LIVE] }, publishedAt: { not: null } }, select: { id: true } }),
    hasValuers(db),
    talk
      ? db.supportTicket.findFirst({
          where: { id: talk.ticketId, visitorKey: talk.visitorKey, websiteId: tenant.websiteId },
          select: { propertyId: true, requesterName: true, requesterEmail: true, requesterPhone: true },
        })
      : null,
  ]);

  const linkOf = async (id: string) => (await propertyCards(db, [id])).get(id)?.url ?? null;
  const addHome = async (home: HomeFacts) =>
    sources.add({
      ...{ key: `home:${home.id}`, home: home.id, heading: titleOf(home), body: detailsOf(home), link: await linkOf(home.id) },
    });
  /** Whoever asks about one home is talking about it: the team sees it, and its agent is asked first. */
  const turnTo = async (id: string) => {
    if (talk && ticket && ticket.propertyId !== id) {
      await db.supportTicket.updateMany({ where: { id: talk.ticketId, visitorKey: talk.visitorKey }, data: { propertyId: id } });
      ticket.propertyId = id;
    }
  };
  const offer = async (free: Extract<FreeTimes, { found: true }>) => {
    const { home, timeZone, times } = free;
    outcome.times = { propertyId: home.id, timeZone, times: times.map((time) => time.toISOString()) };
    outcome.timesAt = titleOf(home);
    const at = sources.add({
      ...{ key: `times:${home.id}`, home: home.id, heading: `Free times to view ${titleOf(home)}` },
      ...{ body: `Clock of ${timeZone}: ${times.map((time) => clockAt(time, timeZone)).join(", ")}`, link: null },
    });
    return `[${at}] Free times at ${titleOf(home)}, id ${home.id}, on the clock of ${timeZone}: ${times.map((time) => clockAt(time, timeZone)).join(", ")}. The visitor sees them as buttons.`;
  };

  const clocks = (times: (Date | string)[], timeZone: string) => times.map((time) => clockAt(time, timeZone)).join(", ");
  /** Times for a valuation visit, as buttons and as a source the answer can rest on. */
  const offerVisit = (address: string, timeZone: string, times: Date[]) => {
    outcome.times = { visit: "valuation", timeZone, times: times.map((time) => time.toISOString()) };
    outcome.timesAt = address;
    const at = sources.add({
      ...{ key: "times:valuation", heading: `Free times for a valuation visit at ${address}` },
      ...{ body: `Clock of ${timeZone}: ${clocks(times, timeZone)}`, link: null },
    });
    return `[${at}] Free times for a valuation visit at ${address}, on the clock of ${timeZone}: ${clocks(times, timeZone)}. The visitor sees them as buttons.`;
  };
  /** The values of the open question, when it is this one and the visitor agreed to it in their own words. */
  const agreed = (key: Asked["key"], same: Record<string, string>) =>
    waiting?.key === key && Object.entries(same).every(([name, value]) => waiting.values[name] === value)
      ? Object.fromEntries(
          Object.entries(waiting.values).flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : [])),
        )
      : null;
  const carry = async (talk: Talk, key: Asked["key"], values: Record<string, string>) => {
    const done = await carryOut(talk, { key, values }, { consentText: waiting!.consentText, requestKey: waiting!.id });
    outcome.act = done.act;
    outcome.times = done.times;
    return done.ok ? "It is done. The system tells the visitor." : "It could not be done. The system tells the visitor why.";
  };

  const lookedAt = ticket?.propertyId ? await getProperty(workspaceId, ticket.propertyId) : null;
  if (lookedAt)
    sources.add({
      ...{ key: `home:${lookedAt.id}`, home: lookedAt.id, heading: `The home they are looking at: ${titleOf(lookedAt)}` },
      ...{ body: detailsOf(lookedAt), link: await linkOf(lookedAt.id) },
    });

  const run: Record<string, (input: unknown) => Promise<string>> = {
    async search_homes(input) {
      const result = await searchProperties(workspaceId, homeFilter.parse(input));
      if (!result.homes.length) return "No home is available that comes close. Say so, and offer to note what they look for.";
      const cards = await propertyCards(
        db,
        result.homes.map(({ home }) => home.id),
      );
      const lines = result.homes.map(({ home, differs }) => {
        found.add(home.id);
        const body = [factsOf(home), differs.length > 0 && `differs from what they asked: ${differs.join("; ")}`]
          .filter(Boolean)
          .join(" | ");
        const link = cards.get(home.id)?.url ?? null;
        const at = sources.add({ key: `home:${home.id}`, home: home.id, heading: titleOf(home), body, link });
        return `[${at}] ${titleOf(home)} | ${body}`;
      });
      const more = result.total - result.homes.length;
      const head = result.exact
        ? `${result.total} ${result.total === 1 ? "home fits" : "homes fit"}${more > 0 ? `, the best ${result.homes.length} are below` : ""}.`
        : "Nothing fits everything they asked for. These come closest: say how each one you name differs.";
      return `${head}\n${lines.join("\n")}\nThe homes you use are shown to the visitor as cards, so keep the text short.`;
    },
    async get_home(input) {
      const home = await getProperty(workspaceId, homeInput.parse(input).home);
      if (!home) return NOT_OPEN.not_available;
      await turnTo(home.id);
      return `[${await addHome(home)}] ${titleOf(home)}\n${detailsOf(home)}`;
    },
    async find_times(input) {
      const { home, ...when } = homeInput.extend({ from: timesInput.shape.from, days: timesInput.shape.days }).parse(input);
      const free = await listFreeTimes(workspaceId, { propertyId: home, ...when }, now);
      if (!free.found) return NOT_OPEN[free.reason];
      await turnTo(home);
      if (free.times.length) return offer(free);
      return "The agent has no free time in these days. Offer to look at later days, or to have the agent call back.";
    },
    async book_viewing(input) {
      const { home, day, time, confirmed, ...given } = bookInput.parse(input);
      const wanted = await viewingTime(workspaceId, home, { day, time }, now);
      if (!wanted.found) return NOT_OPEN[wanted.reason];
      if (!wanted.free) {
        const others = await listFreeTimes(workspaceId, { propertyId: home, from: day }, now);
        if (!others.found || !others.times.length)
          return "That time is not free, and neither are the days after it. Ask for another day.";
        return `That time is not free. Say so and offer the free times.\n${await offer(others)}`;
      }
      if (!talk) return TEST;
      await turnTo(home);
      const person = await whoIsIt(talk, given);
      if (!person.done) return askFor(person);
      const start = wanted.start.toISOString();
      const said = waiting?.key === "book_viewing" && waiting.values.propertyId === home && waiting.values.start === start;
      if (confirmed && waiting && said) {
        const values = Object.fromEntries(
          Object.entries(waiting.values).flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : [])),
        );
        const done = await carryOut(
          talk,
          { key: waiting.key, values },
          { consentText: waiting.consentText, requestKey: waiting.id },
        );
        outcome.act = done.act;
        outcome.times = done.times;
        return done.ok
          ? "It is booked. The system tells the visitor."
          : "It could not be booked. The system tells the visitor why.";
      }
      const values = { propertyId: home, start, name: person.name!, email: person.email ?? "", phone: person.phone ?? "" };
      const contact = [person.email, person.phone].filter(Boolean).join(", ");
      outcome.ask = {
        key: "book_viewing",
        values: Object.fromEntries(Object.entries(values).filter(([, value]) => value)),
        act: {
          ...{ kind: "viewing", state: "ask", home: titleOf(wanted.home), start, timeZone: wanted.timeZone },
          ...{ name: person.name!, contact },
        },
      };
      return "Everything is there. The system now asks the visitor to confirm the home, the time and their details. Do not ask it yourself.";
    },
    async find_valuation_times(input) {
      const { from, days, ...home } = visitTimesInput.parse(input);
      const free = await listValuationTimes(workspaceId, home, { from, days }, now);
      if (!free.found) return NO_VISIT[free.reason];
      if (free.times.length) return offerVisit(addressLine(home), free.timeZone, free.times);
      return "Nobody who values homes there has a free time in these days. Offer to look at later days, or to pass the conversation to a person.";
    },
    async book_valuation(input) {
      const { day, time, confirmed, name, email, phone, ...home } = visitInput.parse(input);
      const given = { name, email, phone };
      const address = addressLine(home);
      const wanted = day && time ? await valuationTime(workspaceId, home, { day, time }, now) : null;
      const open = wanted ?? (await listValuationTimes(workspaceId, home, {}, now));
      if (!open.found) {
        if (open.reason === "nobody") return NO_VISIT.nobody;
        if (!talk) return TEST;
        const person = await whoIsIt(talk, given);
        if (!person.done) return `${ELSEWHERE[open.reason]} ${askFor(person)}`;
        const saved = await saveValuationWish(talk, { ...home, ...given });
        if (!saved.done)
          return "needs" in saved ? askFor(saved) : "A visit can be booked at this address after all. Call find_valuation_times.";
        outcome.act = { kind: "valuation", state: "outside" };
        return "No visit was booked. Their wish is saved and a colleague was told. The system tells the visitor.";
      }
      if (!wanted || !wanted.found || !wanted.free) {
        const others = wanted ? await listValuationTimes(workspaceId, home, { from: day }, now) : open;
        if (!others.found || !("times" in others) || !others.times.length)
          return "No time is free on that day or the days after it. Ask for another day.";
        const first = wanted ? "That time is not free. Say so and offer the free times." : "A day and a time are still missing.";
        return `${first}\n${offerVisit(address, others.timeZone, others.times)}`;
      }
      if (!talk) return TEST;
      const person = await whoIsIt(talk, given);
      if (!person.done) return askFor(person);
      const start = wanted.start.toISOString();
      const said = agreed("book_valuation", { street: home.street, place: home.place, start });
      if (confirmed && said) return carry(talk, "book_valuation", said);
      const values = { ...home, start, name: person.name!, email: person.email ?? "", phone: person.phone ?? "" };
      const contact = [person.email, person.phone].filter(Boolean).join(", ");
      outcome.ask = {
        key: "book_valuation",
        values: Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (value ? [[key, value]] : []))),
        act: { kind: "valuation", state: "ask", address, start, timeZone: wanted.timeZone, name: person.name!, contact },
      };
      return "Everything is there. The system now asks the owner to confirm the address, the time and their details. Do not ask it yourself.";
    },
    async change_valuation(input) {
      const { action, email, phone, day, time, confirmed } = changeInput.parse(input);
      if (!talk) return TEST;
      const own = await ownValuation(talk, { email, phone });
      if (!own.found) {
        if (own.reason === "needs_detail")
          return "Ask for the email address or the phone number the visit was booked with. A name or an address is not enough.";
        outcome.act = { kind: "valuation", state: "refused" };
        return "It could not be confirmed that the booking is theirs. Nothing was changed. The system tells the visitor and offers a message to the valuer: when they want that, use pass_to_team.";
      }
      const { eventId, address, timeZone } = own;
      if (action === "cancel") {
        const said = agreed("cancel_valuation", { eventId });
        if (confirmed && said) return carry(talk, "cancel_valuation", said);
        outcome.ask = {
          key: "cancel_valuation",
          values: { eventId },
          act: { kind: "valuation", state: "cancelAsk", address, start: own.start.toISOString(), timeZone },
        };
        return "The system now asks the owner to confirm that the visit is cancelled. Do not ask it yourself.";
      }
      const minutes = time ? minutesOf(time) : null;
      const start = day && minutes !== null ? momentOf(day, minutes, timeZone) : null;
      if (!start || !(await canMoveValuation(talk, eventId, start))) {
        const others = await otherValuationTimes(talk, eventId, day);
        if (!others.length)
          return "No other time is free in the two weeks from that day. Ask for another day, or offer a person.";
        const first = start
          ? "That time is not free."
          : `Their visit at ${address} is booked for ${clockAt(own.start, timeZone)}.`;
        return `${first} Ask which other time suits them.\n${offerVisit(address, timeZone, others)}`;
      }
      const moveTo = start.toISOString();
      const said = agreed("move_valuation", { eventId, start: moveTo });
      if (confirmed && said) return carry(talk, "move_valuation", said);
      outcome.ask = {
        key: "move_valuation",
        values: { eventId, start: moveTo },
        act: { kind: "valuation", state: "moveAsk", address, start: moveTo, timeZone },
      };
      return "The system now asks the owner to confirm the new time. Do not ask it yourself.";
    },
    async save_contact(input) {
      const given = leadInput.parse(input);
      if (!talk) return TEST;
      const saved = await saveLead(talk, given);
      return saved.done ? "Saved. Do not ask for these details again." : askFor(saved);
    },
    async request_callback(input) {
      const { wanted, reason, ...given } = callbackInput.parse(input);
      if (!talk) return TEST;
      const person = await whoIsIt(talk, given, "phone");
      if (!person.done) return askFor(person);
      const values = { phone: person.phone!, name: person.name, email: person.email, wanted, reason };
      outcome.ask = {
        key: "request_callback",
        values: Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value ? [[name, value]] : []))),
        act: { kind: "callback", state: "ask", phone: person.phone!, company: workspace.name },
      };
      return "The system now asks the visitor to confirm the number. Do not ask it yourself.";
    },
    async do_not_call(input) {
      if (!talk) return TEST;
      const blocked = await blockNumber(talk, contactInput.pick({ phone: true }).parse(input));
      return blocked.done
        ? "Done. Tell the visitor that nobody will call this number any more and that waiting calls are cancelled."
        : askFor(blocked);
    },
    async pass_to_team(input) {
      const { reason, summary } = handOverInput.parse(input);
      if (!talk) return TEST;
      outcome.handOver = { reason, summary };
      return "A person takes over. The system tells the visitor.";
    },
  };

  const list = [
    ...(homes ? HOME_TOOLS : []),
    ...(valuers ? [VALUATION_TIMES] : []),
    ...(readOnly ? [] : [...(homes ? [BOOK] : []), ...(valuers ? VALUATION_CHANGES : []), ...PEOPLE_TOOLS]),
    PASS_ON,
  ];
  const known = (value: string | null | undefined) => (value ? "known" : "not known");
  return {
    outcome,
    found,
    context: [
      `The company is ${workspace.name}.`,
      `It is ${clockAt(now, workspace.timeZone)} on the clock of ${workspace.timeZone}.`,
      `Prices are in ${workspace.currency} and sizes in ${workspace.areaUnit} unless a source says otherwise. The price of a home to rent is for a month.`,
      ...(homes ? [] : ["No homes are published at the moment."]),
      ...(valuers
        ? [
            "An owner who wants to sell or let, or asks what their home is worth, is offered a valuation visit by a colleague. For that you need the street with its number and the postal code or town.",
          ]
        : []),
      ...(ticket
        ? [
            `About the visitor: name ${known(ticket.requesterName)}, email address ${known(ticket.requesterEmail)}, phone number ${known(ticket.requesterPhone)}. Do not ask for what is known.`,
          ]
        : []),
    ],
    tools: {
      ...{ list, most: MOST_CALLS },
      async run(name, input) {
        if (!list.some((offered) => offered.name === name)) return "There is no such tool.";
        try {
          return await run[name](input);
        } catch (error) {
          if (!(error instanceof z.ZodError)) throw error;
          return `Not understood: ${error.issues.map((issue) => `${issue.path.join(".") || "input"} is not valid`).join("; ")}.`;
        }
      },
    },
  };
}
