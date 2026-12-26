import { ModelError, type ModelCall, type ModelTools } from "@/lib/ai/model";
import { countUse } from "@/lib/security/rate-limit";
import { settings } from "@/lib/settings/env";

/**
 * The stand-in for an AI service in the demo. It reads a few plain words and calls the same tools a model would, so the
 * search, the free times and the booking are the real thing. It never pretends to be more: its name says that it is a
 * script.
 */
export const SCRIPT_NAME = "Scripted demo assistant";
export const SCRIPT_GREETING =
  "Hello. In this demo a small script answers in English, not an AI service. Try: a house with 3 bedrooms to buy, or a flat to rent.";
const CAN =
  "I am a small script for this demo. I can look for homes, for example “a house with 3 bedrooms under 700,000” or “a flat to rent”, show free times for a viewing, book one, and pass you to a person.";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const part = (text: string, name: string) => new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)?.[1] ?? "";

export type Heard = {
  question: string;
  /** What the visitor wrote so far, the question last. */
  own: string[];
  /** Ids of the homes shown last, in the order shown. */
  homes: { id: string; name: string }[];
  /** The times offered last, with the home they are for. */
  offered: { home: string; times: { day: string; time: string }[] } | null;
  sources: { at: number; heading: string; body: string }[];
};

/** Reads the message the chatbot builds for a model (lib/support-bot/prompt.ts). */
export function hear(user: string): Heard {
  const question = part(user, "question").trim();
  const history = part(user, "history").split("\n");
  const own = history.flatMap((line) => /^visitor: (.*)$/.exec(line)?.[1] ?? []);
  const said = history.filter((line) => line.startsWith("assistant:")).join("\n");
  const lastOf = (pattern: RegExp) => [...said.matchAll(pattern)].at(-1);
  const shown = lastOf(/\[homes shown[^:]*: ([^\]]*)\]/g)?.[1] ?? "";
  const times = lastOf(/\[times offered for the home with id ([\w-]+): ([^\]]*)\]/g);
  const sources = part(user, "sources")
    .split(/\n\n(?=\[\d+\] )/)
    .flatMap((block) => {
      const found = /^\[(\d+)\] (.*)\n([\s\S]*)$/.exec(block);
      return found ? [{ at: Number(found[1]), heading: found[2], body: found[3] }] : [];
    });
  return {
    question,
    own: own.at(-1) === question ? own : [...own, question],
    homes: [...shown.matchAll(/id ([\w-]+): ([^;]*)/g)].map(([, id, name]) => ({ id, name: name.trim() })),
    offered:
      (times && {
        home: times[1],
        times: [...times[2].matchAll(/(\d{4}-\d\d-\d\d) (\d\d:\d\d)/g)].map(([, day, time]) => ({ day, time })),
      }) ||
      null,
    sources,
  };
}

/** The offered time a message names: "Tuesday, December 29 at 9:00 AM", "29 Dec 14:30" or "at 9 am". */
export function pickedTime(text: string, times: { day: string; time: string }[]) {
  const said = text.toLowerCase();
  const clock = /\b(\d{1,2})(?::(\d\d))?\s*(am|pm)\b|\b(\d{1,2}):(\d\d)\b/.exec(said);
  if (!clock) return null;
  const hour = clock[4] ? Number(clock[4]) : (Number(clock[1]) % 12) + (clock[3] === "pm" ? 12 : 0);
  const time = `${String(hour).padStart(2, "0")}:${clock[5] ?? clock[2] ?? "00"}`;
  const same = times.filter((offered) => offered.time === time);
  const month = MONTHS.findIndex((name) => new RegExp(`\\b${name}`).test(said));
  const number = /\b(\d{1,2})(?:st|nd|rd|th)?\b(?!:|\s*(?:am|pm))/.exec(said.replace(clock[0], " "))?.[1];
  if (month >= 0 && number) {
    const end = `-${String(month + 1).padStart(2, "0")}-${number.padStart(2, "0")}`;
    return same.find((offered) => offered.day.endsWith(end)) ?? null;
  }
  return same[0] ?? null;
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
/** Name and email address from "Maria Santos, maria@example.com" or "I am Maria". */
export function personIn(lines: string[]) {
  const email = lines.flatMap((line) => EMAIL.exec(line)?.[0] ?? []).at(-1);
  const names = lines.flatMap((line) => {
    const told = /\b(?:my name is|i am|i'm|this is)\s+([\p{Lu}][\p{L}'-]+(?:\s+[\p{Lu}][\p{L}'-]+){0,2})/iu.exec(line)?.[1];
    if (told && /^\p{Lu}/u.test(told)) return [told];
    if (!EMAIL.test(line)) return [];
    const before = line
      .slice(0, line.search(EMAIL))
      .replace(/\b(?:my name is|i am|i'm|and|my|email|mail|is|address)\b/gi, " ")
      .replace(/[^\p{L}' -]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    return before.length > 1 && before.length < 60 ? [before] : [];
  });
  return { ...(names.at(-1) && { name: names.at(-1) }), ...(email && { email }) };
}

const amount = (digits: string, unit?: string) =>
  Number(digits.replace(/[, ]/g, "")) * (/^k/i.test(unit ?? "") ? 1_000 : /^m/i.test(unit ?? "") ? 1_000_000 : 1);
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };

/** What to search for, or null when the message does not look for a home. */
export function searchIn(text: string): Record<string, unknown> | null {
  const said = text.toLowerCase();
  const filter: Record<string, unknown> = {};
  if (/\b(rent|rental|renting|to let|lease|a month)\b/.test(said)) filter.purpose = "RENT";
  else if (/\b(buy|buying|sale|purchase)\b/.test(said)) filter.purpose = "SALE";
  const types = [
    /\b(flat|apartment|studio)s?\b/.test(said) && "apartment",
    /\b(house|villa|cottage)s?\b/.test(said) && "house",
  ].filter(Boolean);
  if (types.length) filter.types = types;
  const rooms = /\b(\d|one|two|three|four|five)[ -]?(?:\+ ?)?(?:bed|bedroom|br)s?\b/.exec(said)?.[1];
  if (rooms) filter.bedroomsMin = NUMBERS[rooms] ?? Number(rooms);
  const most =
    /\b(?:under|below|up to|max(?:imum)?|at most|less than|budget(?: of| is)?)\s*[$€£]?\s*(\d[\d, .]*\d|\d)\s*(k|m|million)?\b/.exec(
      said,
    );
  if (most) filter.priceMax = amount(most[1].replace(/\.$/, ""), most[2]);
  const places = ["Harbor", "Old Town", "Riverton"].filter((place) => said.includes(place.toLowerCase()));
  if (places.length) filter.places = places;
  const features = ["garden", "balcony", "parking", "garage"].filter((feature) => said.includes(feature));
  if (features.length) filter.features = features;
  return Object.keys(filter).length || /\b(homes?|propert(?:y|ies)|listings?|place to live)\b/.test(said) ? filter : null;
}

type Reply = { kind: "answer" | "chat" | "cannot"; answer: string; used?: number[] };
const numbersIn = (told: string) => [...told.matchAll(/^\[(\d+)\]/gm)].map(([, at]) => Number(at));

/** What the script says to one message. It may use the tools the workspace opened, and only those. */
export async function answerByScript(user: string, tools?: ModelTools): Promise<Reply> {
  const heard = hear(user);
  const { question, own, homes, offered, sources } = heard;
  const said = question.toLowerCase();
  const open = new Set(tools?.list.map(({ name }) => name));
  const ask = (name: string, input: object) => (open.has(name) ? tools!.run(name, input) : Promise.resolve(""));

  if (/\b(person|human|somebody|someone|agent|colleague|complain|complaint|sell|selling|valuation|worth)\b/.test(said)) {
    const selling = /\b(sell|selling|valuation|worth)\b/.test(said);
    if (open.has("pass_to_team")) {
      const reasons = tools!.list.find(({ name }) => name === "pass_to_team")?.schema as {
        properties?: { reason?: { enum?: string[] } };
      };
      const known = reasons.properties?.reason?.enum ?? [];
      const reason = known.find((one) => (/complain/.test(said) ? /complaint/ : /asked|person|request/).test(one)) ?? known[0];
      await ask("pass_to_team", { reason, summary: `The visitor wrote: ${question.slice(0, 300)}` });
      return {
        kind: "chat",
        answer: selling
          ? "A colleague should look at that. In this demo the colleague is you: open Conversations in the CRM to answer."
          : "In this demo the person is you: open Conversations in the CRM to answer this chat.",
      };
    }
  }

  // A time stays picked while the visitor is asked for a name and an email address.
  const picked =
    offered &&
    [...own]
      .reverse()
      .map((line) => pickedTime(line, offered.times))
      .find(Boolean);
  const person = personIn(own);
  if (offered && picked && (pickedTime(question, offered.times) || EMAIL.test(question) || personIn([question]).name)) {
    const told = await ask("book_viewing", { home: offered.home, ...picked, ...person });
    if (/^Still missing/.test(told))
      return {
        kind: "chat",
        answer:
          "Which name and email address should I put on the viewing? You can invent them, for example: Maria Santos, maria@example.com",
      };
    if (/not valid/.test(told)) return { kind: "chat", answer: "That email address does not look right. Please write it again." };
    const used = numbersIn(told);
    if (used.length) return { kind: "answer", answer: "That time is not free any more. These are.", used };
    return { kind: "chat", answer: told ? "Thank you. Please check the details below." : CAN };
  }

  const nth = ["first", "second", "third", "fourth"].findIndex((word) => said.includes(word));
  const meant =
    homes.find(({ name }) => said.includes(name.toLowerCase().split(",")[0])) ??
    homes[nth] ??
    (homes.length === 1 ? homes[0] : undefined);
  if (/\b(view|viewing|visit|see|look at|show me around|come by|times?)\b/.test(said) && homes.length) {
    const home = meant ?? homes[0];
    const told = await ask("find_times", { home: home.id });
    const used = numbersIn(told);
    if (used.length) return { kind: "answer", answer: `These times are free for ${home.name}. Pick one.`, used };
    return { kind: "chat", answer: "There is no free time in the next days. Ask for a person and they will find one." };
  }

  const wanted = searchIn(question);
  if (wanted && !(meant && /\b(does|is there|has|have|how|what)\b/.test(said))) {
    const told = await ask("search_homes", wanted);
    const used = numbersIn(told).slice(0, 3);
    if (used.length)
      return {
        kind: "answer",
        answer: told.startsWith("Nothing fits everything")
          ? "Nothing fits all of that. These come closest. Would you like to see one of them?"
          : "Here is what I found. Would you like to see one of them?",
        used,
      };
    return { kind: "chat", answer: "No home comes close to that. Try fewer wishes, for example only “homes to rent”." };
  }
  if (meant && homes.length && question.length > 3) {
    const told = await ask("get_home", { home: meant.id });
    const used = numbersIn(told);
    const text = told.split("\n").at(-1) ?? "";
    if (used.length && !text.startsWith("id ")) return { kind: "answer", answer: text.slice(0, 900), used: used.slice(0, 1) };
  }

  const words = said.match(/\p{L}{4,}/gu) ?? [];
  const fits = sources
    .map((source) => ({ ...source, score: words.filter((word) => source.heading.toLowerCase().includes(word)).length }))
    .sort((a, b) => b.score - a.score)[0];
  if (fits?.score)
    return {
      kind: "answer",
      answer: fits.body
        .replace(/^#+ .*$/gm, "")
        .trim()
        .slice(0, 600),
      used: [fits.at],
    };
  return { kind: "chat", answer: CAN };
}

const CHAT_PER_WORKSPACE = 60;
export const LIMIT_REACHED =
  "The chat of this demo has reached its limit for today. To see how a conversation goes on, open the recorded conversation from the page about this demo.";

/** Takes the place of the AI providers in demo mode. Nothing is sent anywhere. */
export const scriptedCall =
  (workspaceId: string, perDay = CHAT_PER_WORKSPACE): ModelCall =>
  async ({ user, tools, jsonSchema, schema }) => {
    const usage = { inputTokens: 0, outputTokens: 0 };
    if (jsonSchema.name === "conversation_summary") {
      const { own } = hear(user);
      const text = own.filter(Boolean).at(-1) ?? "";
      const data = {
        summary: `Written by the demo script, not by an AI service.${text && ` Last message: ${text.slice(0, 200)}`}`,
        open: [],
      };
      return { data: schema.parse(data), usage, model: "demo-script" };
    }
    if (jsonSchema.name !== "support_reply")
      throw new ModelError("The demo has no AI service. This works in an installation of your own.");
    const seconds = 86_400;
    // The workspace first: one that has used up its share must not use up everybody's.
    const reached =
      (await countUse(`demo:chat:${workspaceId}`, seconds)) > perDay ||
      (await countUse("demo:chat", seconds)) > settings().DEMO_CHAT_PER_DAY;
    const {
      kind,
      answer,
      used = [],
    } = reached ? { kind: "chat" as const, answer: LIMIT_REACHED } : await answerByScript(user, tools);
    const data = { kind, answer, used_sources: used, confidence: 0.9, declined_contact: false };
    return { data: schema.parse(data), usage, model: "demo-script" };
  };
