import { buildContext } from "@/lib/access/context";
import { localTime } from "@/lib/calendar/time";
import { systemDb, workspaceDb } from "@/lib/db";
import { mailBody } from "@/lib/mail/layout";
import { queueMail } from "@/lib/outbox/queue";
import { byChannel, FEW, figuresOf, middle, shareOf } from "@/lib/results/figures";
import { dealResults, enquiryResults, type EnquiryResults } from "@/lib/results/results";
import { viewerOf } from "@/lib/results/scope";
import { appAddress } from "@/lib/settings/address";

const SENDING_HOUR = 8;
/** A server that was off on the first still sends within these days. Later, the summary would be old news. */
const DAYS_TO_SEND = 5;
/** Names in the list of a quiet month, and of people who still wait. The rest is one press away. */
const MOST_NAMES = 10;

const CHANNEL_WORDS: Record<string, string> = {
  ...{ chat: "website chat", website: "website form", phone: "phone", email: "email", whatsapp: "WhatsApp" },
  ...{ sms: "text message", portal: "portal", manual: "added by hand" },
};
const wordOf = (channel: string) => CHANNEL_WORDS[channel] ?? channel;
const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
const lasted = (minutes: number) =>
  minutes < 1
    ? "under a minute"
    : minutes < 90
      ? count(Math.round(minutes), "minute", "minutes")
      : count(Math.round(minutes / 60), "hour", "hours");

const dayWords = (day: string) =>
  new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "long", timeZone: "UTC" });

/** The summary in sentences. With few enquiries it lists them and leaves shares and usual times out. */
export function summaryLines(data: EnquiryResults, dealsWon: number | null): string[] {
  const figures = figuresOf(data.list, data.goal);
  const { written, answered, timed, missed, viewings, valuations, all } = figures;
  const before = data.before_;
  const lines: string[] = [];
  const change = all.length - before.count;
  // The month before is only a month to compare with when the workspace was there for all of it.
  const compare =
    data.startedOn && data.startedOn > data.before.from
      ? ""
      : change === 0
        ? " That is as many as the month before."
        : ` That is ${Math.abs(change)} ${change > 0 ? "more" : "fewer"} than the month before.`;
  if (!all.length) lines.push(`${data.own ? "You had" : "There were"} no enquiries.${compare}`);
  else lines.push(`${count(all.length, "enquiry", "enquiries")} came in.${compare}`);
  if (all.length > 0 && all.length < FEW)
    for (const entry of all)
      lines.push(
        `${dayWords(entry.at)}: ${entry.name}, by ${wordOf(entry.channel)}. ${entry.typed ? "Added by hand." : entry.by ? "Answered." : "Not answered."}`,
      );
  if (written.length >= FEW) {
    lines.push(
      `${answered.length} of ${written.length} messages were answered (${shareOf(answered.length, written.length)}%). ${missed.length ? `${missed.length} got no answer.` : "None was missed."}`,
    );
    if (timed.length >= FEW) {
      const usual = `The usual wait for a first answer was ${lasted(middle(timed.map((entry) => entry.wait!)))}`;
      lines.push(
        before.timed.length >= FEW && !data.startedOn
          ? `${usual}, after ${lasted(middle(before.timed))} the month before.`
          : `${usual}.`,
      );
    }
    const channels = byChannel(all).slice(0, 4);
    lines.push(`They came by ${channels.map(([channel, list]) => `${wordOf(channel)} (${list.length})`).join(", ")}.`);
  }
  if (viewings.length || valuations.length)
    lines.push(
      `They led to ${count(viewings.length, "viewing", "viewings")} and ${count(valuations.length, "valuation", "valuations")}.`,
    );
  if (dealsWon) lines.push(`${count(dealsWon, "home was", "homes were")} sold or rented out.`);
  if (data.waiting.length) {
    const named = data.waiting.slice(0, MOST_NAMES).map((entry) => entry.name);
    const more = data.waiting.length - named.length;
    lines.push(`Still waiting for an answer today: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`);
  } else lines.push("Nobody is waiting for an answer today.");
  return lines;
}

/** The results of the month before, to the chosen people, on its first morning. Each gets what they may see that day. */
export async function sendMonthlySummaries(now = new Date()): Promise<void> {
  const workspaces = await systemDb().workspace.findMany({
    where: { summaryUserIds: { isEmpty: false } },
    select: { id: true, timeZone: true, summaryUserIds: true },
  });
  for (const workspace of workspaces) {
    const local = localTime(now, workspace.timeZone);
    if (Number(local.day.slice(8, 10)) > DAYS_TO_SEND || local.minutes < SENDING_HOUR * 60) continue;
    for (const userId of workspace.summaryUserIds)
      try {
        await sendOne(workspace.id, userId, local.day.slice(0, 7));
      } catch (error) {
        console.warn("[summary] could not be made", error instanceof Error ? error.message : "");
      }
  }
}

async function sendOne(workspaceId: string, userId: string, month: string): Promise<void> {
  const key = `summary:${month}:${userId}`;
  const db = workspaceDb(workspaceId);
  if (await db.outboxMessage.findFirst({ where: { key }, select: { id: true } })) return;
  const built = await buildContext(userId, workspaceId);
  // Someone who left this workspace gets the context of another one, whose figures must not go out in its name.
  if (built.state !== "ok" || built.context.workspaceId !== workspaceId) return;
  const { context } = built;
  const by = { ...context, ...(await viewerOf(context)) };
  const query = { period: "last", agent: "all", branch: "all" } as const;
  const [data, deals] = await Promise.all([enquiryResults(by, query), dealResults(by, query)]);
  const user = await systemDb().user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const name = new Date(`${data.span.from}T12:00:00Z`).toLocaleDateString("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const title = `${data.own ? "Your results" : "Results"} for ${name}`;
  const body = mailBody({
    title,
    paragraphs: summaryLines(data, deals.homes.length),
    action: { label: "Open results", url: appAddress("/results?period=last") },
    footer: `You get this because an admin of ${context.workspace.name} chose you for the monthly summary.`,
  });
  await queueMail(
    db as unknown as Parameters<typeof queueMail>[0],
    workspaceId,
    { to: user.email, subject: `${context.workspace.name}: ${title}`, ...body },
    { purpose: "summary", personal: false, by: { id: null, name: "InvizoCRM" }, key },
  );
}
