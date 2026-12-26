import { test } from "node:test";
import assert from "node:assert/strict";
import { definitionSchema, MAX_DEPTH, MAX_STEPS, measure, publishProblem, type Definition, type Step } from "./definition";
import { after, answer, choose, start } from "./engine";

const say = (id: string, text = "Hello"): Step => ({ id, type: "message", text });
const buttons = (id: string, labels: [string, Step[]][], text = "Pick one"): Step => ({
  id,
  type: "buttons",
  text,
  options: labels.map(([label, steps], i) => ({ id: `${id}o${i}`, label, steps })),
});
const end = (id: string): Step => ({ id, type: "end" });
const flow = (steps: Step[], trigger: Definition["trigger"] = { type: "new" }): Definition => ({ trigger, steps });
const refusal = (definition: Definition, published: string[] = []) =>
  publishProblem(definition, new Set(published))?.message ?? null;

test("a complete flow publishes", () => {
  const d = flow([
    say("a"),
    buttons("b", [
      [
        "Billing",
        [
          { id: "c", type: "article", articleId: "x" },
          { id: "d", type: "end" },
        ],
      ],
      ["Other", [{ id: "e", type: "person", priority: "HIGH", tag: "vip" }]],
    ]),
  ]);
  assert.equal(refusal(d, ["x"]), null);
  assert.ok(definitionSchema.safeParse(d).success);
});

test("each thing that keeps a flow from publishing is refused, naming the step", () => {
  assert.match(refusal(flow([]))!, /no steps/);
  assert.match(refusal(flow([say("a")], { type: "words", values: [" "] }))!, /at least one word/);
  assert.match(refusal(flow([say("a")], { type: "pages", values: [] }))!, /at least one page/);
  assert.match(refusal(flow([say("a")], { type: "pages", values: ["pricing"] }))!, /start with \//);
  assert.equal(refusal(flow([say("a"), say("b", "  ")])), "Step 2 has no text.");
  assert.equal(refusal(flow([buttons("b", [["Only", [say("c")]]])])), "Step 1 needs at least 2 buttons.");
  assert.equal(
    refusal(
      flow([
        buttons("b", [
          ["", [say("c")]],
          ["B", [say("d")]],
        ]),
      ]),
    ),
    "Step 1, button 1 has no label.",
  );
  assert.equal(
    refusal(
      flow([
        buttons("b", [
          ["Same", [end("c")]],
          ["same", [say("d")]],
        ]),
      ]),
    ),
    "Step 1 has two buttons with the same label.",
  );
  assert.equal(
    refusal(
      flow([
        say("a"),
        buttons("b", [
          ["A", [end("c")]],
          ["B", []],
        ]),
      ]),
    ),
    "Step 2, button 2 leads nowhere. Add a step.",
  );
  assert.equal(
    refusal(
      flow([
        buttons("b", [
          ["A", [say("c", "")]],
          ["B", [say("d")]],
        ]),
      ]),
    ),
    "Step 1, button 1, step 1 has no text.",
  );
  assert.equal(
    refusal(flow([{ id: "a", type: "article", articleId: "draft" }]), ["other"]),
    "Step 1 shares an article that is not published.",
  );
  assert.match(refusal(flow([{ id: "a", type: "end" }, say("b")]))!, /^Step 2 never runs/);
  assert.match(refusal(flow([say("a"), say("a")]))!, /duplicate/);
  for (const text of ["What is your password?", "Enter your card number", "Your IBAN please"]) {
    assert.match(refusal(flow([{ id: "a", type: "ask", text, detail: "answer" }]))!, /asks for a password or payment details/);
  }
  assert.equal(refusal(flow([{ id: "a", type: "ask", text: "Which shipping street is it?", detail: "answer" }, end("z")])), null);
});

test("a branch without an end is refused at its last step", () => {
  const open = flow([
    say("a"),
    buttons("b", [
      ["Buy", [say("c"), { id: "h", type: "homes", text: "These may suit you" }]],
      ["Sell", [{ id: "p", type: "person" }]],
    ]),
  ]);
  const problem = publishProblem(open, new Set());
  assert.equal(problem?.stepId, "h");
  assert.match(problem!.message, /^Step 2, button 1, step 2 has nothing after it/);
  assert.equal(publishProblem(flow([{ id: "v", type: "viewing", text: "When suits you?" }]), new Set())?.stepId, "v");
  for (const type of ["bot", "person", "end"] as const) assert.equal(refusal(flow([say("a"), { id: "z", type }])), null);
});

test("a properties step may be saved with or without a filter, and not with a senseless one", () => {
  const homes = (filter: object) =>
    definitionSchema.safeParse(flow([{ id: "h", type: "homes", text: "Look", ...filter }])).success;
  assert.ok(homes({}));
  assert.ok(homes({ purpose: "RENT", area: "Porto", bedrooms: 0, maxPrice: 1200 }));
  assert.ok(homes({ purpose: null, area: null, bedrooms: null, maxPrice: null }));
  for (const wrong of [{ purpose: "SWAP" }, { bedrooms: -1 }, { bedrooms: 1.5 }, { maxPrice: 0 }, { area: "x".repeat(81) }])
    assert.ok(!homes(wrong), JSON.stringify(wrong));
});

test("a button back to the start needs no steps of its own", () => {
  const d = flow([
    {
      id: "b",
      type: "buttons",
      text: "Pick",
      options: [
        { id: "1", label: "Again", restart: true, steps: [] },
        { id: "2", label: "Done", steps: [{ id: "e", type: "end" }] },
      ],
    },
  ]);
  assert.equal(refusal(d), null);
  assert.deepEqual(choose(d, "b", "1")?.turn, start(d));
});

test("saving refuses more steps or deeper buttons than a flow may have", () => {
  assert.ok(!definitionSchema.safeParse(flow(Array.from({ length: 61 }, (_, i) => say(`s${i}`)))).success);
  let inner: Step[] = [say("leaf")];
  for (let level = 0; level < 5; level += 1)
    inner = [
      buttons(`l${level}`, [
        ["A", inner],
        ["B", [say(`x${level}`)]],
      ]),
    ];
  assert.ok(!definitionSchema.safeParse(flow(inner)).success);
});

test("the size shown while editing is the size that is refused", () => {
  const full = flow(Array.from({ length: MAX_STEPS }, (_, i) => say(`s${i}`)));
  assert.deepEqual(measure(full.steps), { steps: MAX_STEPS, depth: 0 });
  assert.ok(definitionSchema.safeParse(full).success);
  let deep: Step[] = [end("leaf")];
  for (let level = 0; level < MAX_DEPTH; level += 1)
    deep = [
      buttons(`l${level}`, [
        ["A", deep],
        ["B", [end(`x${level}`)]],
      ]),
    ];
  assert.deepEqual(measure(deep), { steps: 1 + MAX_DEPTH * 2, depth: MAX_DEPTH });
  assert.ok(definitionSchema.safeParse(flow(deep)).success);
});

test("the engine waits at buttons and questions, and refuses a bad email", () => {
  const d = flow([
    say("a", "Hi"),
    { id: "q", type: "ask", text: "Your email?", detail: "email" },
    buttons("b", [
      ["Bot", [{ id: "c", type: "bot" }]],
      ["Person", [{ id: "d", type: "person" }]],
    ]),
  ]);
  const first = start(d);
  assert.deepEqual(first.says, [
    { stepId: "a", text: "Hi" },
    { stepId: "q", text: "Your email?" },
  ]);
  assert.deepEqual(answer(d, "q", "not an address"), { invalid: "email" });
  const next = answer(d, "q", " Ann@Example.COM ");
  assert.ok(next && !("invalid" in next));
  assert.equal(next.value, "ann@example.com");
  assert.deepEqual(choose(d, "b", "bo0")?.turn.outcome, { end: "BOT" });
  assert.equal(choose(d, "b", "nope"), null);
  assert.equal(choose(d, "q", "bo0"), null);
  assert.deepEqual(start(flow([say("a")])).outcome, { end: "FINISHED" });
});

test("a phone number and a name are taken as what they are", () => {
  const ask = (detail: "phone" | "name"): Definition => flow([{ id: "q", type: "ask", text: "And you are?", detail }, end("z")]);
  const reading = (value: string) => (value === "020 7946 0000" ? "+442079460000" : null);
  const phone = answer(ask("phone"), "q", "020 7946 0000", reading);
  assert.ok(phone && !("invalid" in phone));
  assert.equal(phone.value, "+442079460000");
  assert.deepEqual(answer(ask("phone"), "q", "call me", reading), { invalid: "phone" });
  const name = answer(ask("name"), "q", " Ann Example ");
  assert.ok(name && !("invalid" in name));
  assert.equal(name.value, "Ann Example");
  assert.deepEqual(answer(ask("name"), "q", "What does it cost?"), { invalid: "name" });
});

test("a flow stops at viewing times and goes on after them", () => {
  const d = flow([
    { id: "h", type: "homes", text: "These may suit you", purpose: "SALE" },
    { id: "v", type: "viewing", text: "When suits you?" },
    say("c", "See you there"),
    end("z"),
  ]);
  const first = start(d);
  assert.deepEqual(
    first.says.map((s) => s.stepId),
    ["h", "v"],
  );
  assert.ok("waiting" in first.outcome && first.outcome.waiting.id === "v");
  const rest = after(d, "v");
  assert.deepEqual(rest?.says, [{ stepId: "c", text: "See you there" }]);
  assert.deepEqual(rest?.outcome, { end: "FINISHED" });
});
