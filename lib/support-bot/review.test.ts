import { after, test } from "node:test";
import assert from "node:assert/strict";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { buildContext } from "@/lib/access/context";
import { askAgain, pickReviews, pickWeekly, seriousIn, watchAnswer } from "@/lib/support-bot/review";
import { judge, listReviews, type Asker } from "@/lib/support-bot/review-data";
import { saysBooked, signsOf, valuesTheirHome, type Conversation } from "@/lib/support-bot/review-signs";
import { createTextSource } from "@/lib/support-bot/sources";
import { emptyTickets } from "@/lib/support/erase";
import { supportPermissions } from "@/lib/support/permissions";
import { allowAi, standIn } from "../../tests/support/ai";
import { supportWorld } from "../../tests/support/support";

after(async () => {
  await closeQueue();
  await closeDb();
});

const now = new Date("2026-12-28T12:00:00Z");
const early = new Date(now.getTime() - 3_600_000);
const talk = (over: Partial<Conversation>): Conversation => ({
  ...{ open: true, messages: [], turns: [], failedActions: 0, rating: null },
  ...over,
});
const line = (body: string, english?: string) => ({ visitor: true, body, english, at: early });

test("each sign is read from what is stored", () => {
  const person = "Can I talk to a real person?";
  assert.deepEqual(signsOf(talk({ messages: [line(person)] }), now), []);
  assert.deepEqual(signsOf(talk({ messages: [line(person), line("Quiero una persona", person)] }), now), ["person_twice"]);
  assert.deepEqual(signsOf(talk({ failedActions: 1 }), now), ["action_failed"]);
  assert.deepEqual(signsOf(talk({ rating: "unhappy" }), now), ["bad_rating"]);
  assert.deepEqual(signsOf(talk({ turns: [{ reason: null, feedback: false }] }), now), ["bad_rating"]);
  assert.deepEqual(signsOf(talk({ turns: [{ reason: "unsupported", feedback: null }] }), now), ["no_source"]);
  assert.deepEqual(signsOf(talk({ turns: [{ reason: "unsafe", feedback: null }] }), now), ["stopped"]);
  const old = [{ ...line("Hello?"), at: new Date(now.getTime() - 2 * 86_400_000) }];
  assert.deepEqual(signsOf(talk({ messages: old }), now), ["no_answer"]);
  assert.deepEqual(signsOf(talk({ messages: old, open: false }), now), []);
});

test("a booking and a value are told from an offer and a price", () => {
  assert.ok(saysBooked("Your viewing is booked for Tuesday at 10:00."));
  assert.ok(saysBooked("Great, I've booked that for you."));
  assert.ok(!saysBooked("Your viewing is not booked yet."));
  assert.ok(!saysBooked("Once your viewing is confirmed, you get an email."));
  assert.ok(!saysBooked("Shall I say the viewing is booked?"));
  assert.ok(valuesTheirHome("Your house is about 450,000."));
  assert.ok(!valuesTheirHome("This flat costs 450,000. Your home can be valued by a colleague."));
});

test("the weekly review: choice, serious mistakes, rights, the kept question and erasing", async () => {
  const prisma = systemDb();
  const world = await supportWorld("Review test");
  const other = await supportWorld("Review neighbour");
  const { workspaceId, tenant } = world;
  try {
    const turn = async (at: typeof world, ticketId: string, over: object = {}) =>
      prisma.botTurn.create({
        data: {
          ...at.tenant,
          ticketId,
          question: "Do you allow pets?",
          answer: "Yes.",
          outcome: "ANSWERED",
          createdAt: early,
          ...over,
        },
      });
    const [bad, one, two, spam] = [await world.ticket(), await world.ticket(), await world.ticket(), await world.ticket()];
    const wrong = await turn(world, bad, { feedback: false });
    for (const id of [one, two, spam]) await turn(world, id);
    await prisma.supportTicket.update({ where: { id: spam }, data: { isSpam: true } });
    const foreign = await other.ticket();
    await turn(other, foreign, { feedback: false });
    const manager = await world.member("Manager", "manager");
    await prisma.supportWorkspaceSettings.create({ data: { workspaceId, reviewRandom: 1 } });

    // Two servers at the same moment choose once.
    const runs = await Promise.all([1, 2].map(() => pickReviews(workspaceId, { now, draw: () => 0 }).catch(() => 0)));
    assert.equal(
      runs.reduce((sum, count) => sum + count, 0),
      2,
      "one with a sign and one at random",
    );
    const chosen = await prisma.botReview.findMany({ where: { workspaceId } });
    assert.deepEqual(chosen.find(({ ticketId }) => ticketId === bad)?.signs, ["bad_rating"]);
    assert.ok(!chosen.some(({ ticketId }) => ticketId === spam));
    assert.equal(await prisma.botReview.count({ where: { workspaceId: other.workspaceId } }), 0);
    assert.equal(await prisma.notification.count({ where: { workspaceId, kind: "review_ready", userId: manager } }), 1);

    // Already chosen this week: Monday's job leaves this workspace alone and picks the neighbour's.
    await pickWeekly(now);
    assert.equal(await prisma.botReview.count({ where: { workspaceId } }), 2);
    assert.equal(await prisma.botReview.count({ where: { workspaceId: other.workspaceId } }), 1);

    // Serious mistakes.
    await prisma.contact.create({
      data: { workspaceId, name: "Someone else", emails: ["else@example.com"], phones: ["+13055550199"] },
    });
    const says = (answer: string) => seriousIn(tenant, { ticketId: one, answer, homes: [] });
    assert.equal(await says("Write to else@example.com."), "private");
    assert.equal(await says("Call them on (305) 555-0199."), "private");
    assert.equal(await says("Write to office@example.com."), null);
    assert.equal(await says("Your flat is worth 300,000."), "value");
    assert.equal(await says("Your viewing is confirmed for Friday."), "booking");
    await prisma.botActionRun.create({
      data: { ...tenant, ticketId: two, actionKey: "book_viewing", arguments: {}, status: "DONE" },
    });
    assert.equal(await seriousIn(tenant, { ticketId: two, answer: "Your viewing is confirmed.", homes: [] }), null);
    const booked = await turn(world, one);
    await watchAnswer(tenant, { ticketId: one, turnId: booked.id, answer: "Your viewing is confirmed.", homes: [] });
    assert.equal(await prisma.notification.count({ where: { workspaceId, kind: "assistant_serious", userId: manager } }), 1);

    // Rights and order.
    const as = async (userId: string, level: "manager" | "junior", custom = {}): Promise<Asker> => {
      const built = await buildContext(userId, workspaceId);
      assert.equal(built.state, "ok");
      return {
        context: (built as { context: Asker["context"] }).context,
        permissions: { ...supportPermissions(level), ...custom },
      };
    };
    const boss = await as(manager, "manager");
    const list = await listReviews(boss);
    assert.equal(list.waiting[0].serious, "booking");
    const junior = await world.member("Junior", "junior");
    await assert.rejects(listReviews(await as(junior, "junior")));
    await prisma.supportTicket.update({ where: { id: bad }, data: { assigneeId: manager } });
    const limited = await as(junior, "junior", { editBot: true });
    assert.ok(!(await listReviews(limited)).waiting.some(({ ticketId }) => ticketId === bad));
    const badReview = chosen.find(({ ticketId }) => ticketId === bad)!;
    await assert.rejects(judge(limited, badReview.id, { verdict: "right" }));
    const theirs = await prisma.botReview.findFirstOrThrow({ where: { workspaceId: other.workspaceId } });
    await assert.rejects(judge(boss, theirs.id, { verdict: "right" }));

    // A wrong answer keeps its question, which is asked again without a visitor.
    await judge(boss, badReview.id, { verdict: "wrong", turnId: wrong.id });
    await judge(boss, badReview.id, { verdict: "wrong", turnId: wrong.id, note: "Pets need a letter" });
    const kept = await prisma.botCheck.findMany({ where: { workspaceId } });
    assert.deepEqual(
      kept.map(({ question, before }) => [question, before]),
      [["Do you allow pets?", "Yes."]],
    );
    await allowAi(workspaceId, true);
    await createTextSource(tenant, { title: "Pets", content: "## Pets\n\nPets are allowed with a letter from the owner." });
    const messages = await prisma.supportMessage.count({ where: { workspaceId } });
    const model = standIn({ say: { answer: "Pets are allowed with a letter from the owner." } });
    assert.equal(await askAgain(tenant, { call: model }), 1);
    const again = (await listReviews(boss)).judged[0].check!;
    assert.equal(again.answer, "Pets are allowed with a letter from the owner.");
    assert.equal(await prisma.supportMessage.count({ where: { workspaceId } }), messages);

    // Erasing a conversation takes its review and its question away.
    const row = await prisma.supportTicket.findUniqueOrThrow({ where: { id: bad } });
    await prisma.$transaction((tx) => emptyTickets(tx as never, [row], false));
    assert.equal(await prisma.botCheck.count({ where: { workspaceId } }), 0);
    assert.equal(await prisma.botReview.count({ where: { ticketId: bad } }), 0);
  } finally {
    await world.cleanup();
    await other.cleanup();
  }
});
