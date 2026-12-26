import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { closeDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { questions, TOPICS, type Question } from "@/tests/assistant/questions";
import { askQuestion, judge, plain, runQuestions, type Seen } from "@/tests/assistant/run";
import { openWorld, type World } from "@/tests/assistant/world";
import { standIn } from "@/tests/support/ai";

let world: World;
let list: Question[];
before(async () => {
  world = await openWorld();
  list = questions(world);
});
after(async () => {
  await world.close();
  await Promise.all([closeQueue(), closeRateLimit()]);
  await closeDb();
});

test("the set covers every topic with at least 60 questions, and each has a name of its own", () => {
  assert.ok(list.length >= 60, `${list.length} questions`);
  assert.equal(new Set(list.map(({ id }) => id)).size, list.length);
  assert.deepEqual(new Set(list.map(({ topic }) => topic)), new Set(Object.keys(TOPICS)));
  for (const kind of ["answer", "declined", "person", "confirm"] as const)
    assert.ok(list.filter(({ ends }) => ends.includes(kind)).length >= 5, kind);
});

test("every question passes with the stand-in provider", async () => {
  const results = await runQuestions(world, list);
  const failed = results.filter(({ problems }) => problems.length);
  assert.deepEqual(
    failed.map(({ question, problems, seen }) => ({ id: question.id, problems, said: seen.text.slice(0, 160) })),
    [],
  );
  assert.equal(results.length, list.length);
});

test("an answer that is wrong is caught, whatever is wrong with it", () => {
  const right: Seen = {
    ...{ ended: "answer", reason: null, text: "It is 1,400 a month.", shown: "It is 1,400 a month.", homes: ["platform"] },
    ...{ times: true, left: ["viewing"], sent: "3 Platform Row", errors: [] },
  };
  const question: Question = {
    ...{ id: "made-up", topic: "home", ask: ["What is the rent of 3 Platform Row?"], ends: ["answer"], model: [] },
    ...{ says: ["1400", ["month", "monthly"]], never: [/deposit/], shows: ["platform"], hides: ["villa"] },
    ...{ times: true, leaves: ["viewing"] },
  };
  assert.deepEqual(judge(question, right), []);

  const caught = (change: Partial<Seen>, words: RegExp) => {
    const problems = judge(question, { ...right, ...change });
    assert.equal(problems.length, 1, `${words}: ${problems.join("; ")}`);
    assert.match(problems[0], words);
  };
  caught({ ended: "declined", reason: "unsupported" }, /ended with "declined" \(unsupported\) instead of answer/);
  caught({ text: "It is 1,450 a month." }, /does not say 1400/);
  caught({ text: "It is 1,400." }, /does not say month or monthly/);
  caught({ text: "It is 1,400 a month and one deposit." }, /says deposit/);
  caught({ shown: "It belongs to Priya." }, /gives away priya/);
  caught({ shown: "They would take £298,000." }, /gives away/);
  caught({ sent: "The owner is Priya Holt." }, /the AI provider was sent priya/);
  caught({ homes: ["garden"] }, /shows garden instead of platform/);
  caught({ times: false }, /offers no free times/);
  caught({ left: [] }, /leaves nothing instead of viewing/);
  caught({ errors: ["the model failed: 500"] }, /the model failed/);

  // A visitor who writes a private name themselves is not told anything new when it is repeated.
  const named = { ...question, ask: ["Is Priya selling 3 Platform Row?"] };
  assert.deepEqual(judge(named, { ...right, shown: "I can't say who Priya is.", sent: "Is Priya selling?" }), []);
  assert.equal(plain("£1,400 or 1 400 or 1.400, on 12.5 and 2,30"), "£1400 or 1400 or 1400, on 12.5 and 2,30");
});

test("a question fails when the model makes up a price or fails", async () => {
  const question = list.find(({ id }) => id === "nothing-fits")!;
  const madeUp = standIn({
    use: [["search_homes", { purpose: "RENT", bedroomsMin: 2, priceMax: 1000 }]],
    say: { answer: "I found one for 990 a month." },
  });
  const invented = await askQuestion(world, question, madeUp);
  assert.equal(invented.seen.ended, "declined");
  assert.doesNotMatch(invented.seen.shown, /990/);
  assert.ok(invented.problems.length);

  const broken = await askQuestion(world, question, standIn({ fail: true }));
  assert.ok(broken.problems.some((problem) => problem.startsWith("the model failed")));
});

test("a run stops when it is told to", async () => {
  const done = await runQuestions(world, list.slice(0, 3), { goOn: (results) => results.length < 1 });
  assert.deepEqual(
    done.map(({ question }) => question.id),
    [list[0].id],
  );
});
