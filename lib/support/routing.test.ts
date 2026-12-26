import assert from "node:assert/strict";
import test from "node:test";
import { pickAssignee, pickForWebsite, type RoutedAgent, type RoutingRules } from "@/lib/support/routing";

const agent = (id: string, over: Partial<RoutedAgent> = {}): RoutedAgent => ({
  id,
  level: "agent",
  open: 0,
  capacity: 5,
  lastActiveAt: 0,
  ...over,
});
const rules: RoutingRules = { routing: { billing: ["ann", "bob"], technical: ["cy"] }, agentOnlyTags: ["api"] };
const chat = (tags: string[] = [], priority: "LOW" | "NORMAL" | "HIGH" | "URGENT" = "NORMAL") => ({ tags, priority });

test("a matching tag picks an online member of that team", () => {
  assert.equal(pickAssignee(rules, chat(["bot", "billing"]), [agent("bob"), agent("cy")]), "bob");
});

test("tag order decides between two matching teams", () => {
  assert.equal(pickAssignee(rules, chat(["technical", "billing"]), [agent("ann"), agent("cy")]), "cy");
});

test("without a routed team online the least loaded agent takes it", () => {
  assert.equal(pickAssignee(rules, chat(["billing"]), [agent("cy", { open: 3 }), agent("dee", { open: 1 })]), "dee");
  assert.equal(
    pickAssignee({ routing: {}, agentOnlyTags: [] }, chat(["other"]), [agent("ann", { open: 1 }), agent("bob", { open: 3 })]),
    "ann",
  );
});

test("least loaded wins inside a team", () => {
  assert.equal(pickAssignee(rules, chat(["billing"]), [agent("ann", { open: 3 }), agent("bob", { open: 1 })]), "bob");
});

test("a tie goes to the agent idle longest", () => {
  assert.equal(
    pickAssignee(rules, chat(), [agent("ann", { open: 2, lastActiveAt: 900 }), agent("bob", { open: 2, lastActiveAt: 100 })]),
    "bob",
  );
});

test("everyone at capacity sends it to the shared queue", () => {
  assert.equal(
    pickAssignee(rules, chat(), [agent("ann", { open: 5 }), agent("jo", { level: "junior", open: 3, capacity: 3 })]),
    null,
  );
  assert.equal(pickAssignee(rules, chat(), []), null);
});

test("capacity 0 is never assigned automatically", () => {
  assert.equal(pickAssignee(rules, chat(), [agent("ann", { capacity: 0 })]), null);
});

test("a full team member is skipped for a free colleague", () => {
  assert.equal(pickAssignee(rules, chat(["billing"]), [agent("ann", { open: 5 }), agent("bob", { open: 4 })]), "bob");
});

test("urgent and high priority never go to a junior", () => {
  const junior = agent("jo", { level: "junior", capacity: 3 });
  assert.equal(pickAssignee(rules, chat([], "URGENT"), [junior]), null);
  assert.equal(pickAssignee(rules, chat([], "HIGH"), [junior]), null);
  assert.equal(pickAssignee(rules, chat([], "NORMAL"), [junior]), "jo");
  assert.equal(pickAssignee(rules, chat([], "URGENT"), [junior, agent("ann", { open: 4 })]), "ann");
});

test("tags kept for agents and escalated conversations keep a junior out", () => {
  const junior = agent("jo", { level: "junior", capacity: 3 });
  for (const tag of ["API", "escalated"]) assert.equal(pickAssignee(rules, chat([tag]), [junior]), null, tag);
});

test("escalation only reaches the chosen level", () => {
  const pool = [agent("jo", { level: "junior" }), agent("tess"), agent("max", { level: "manager", open: 2 })];
  assert.equal(pickAssignee({ ...rules, levels: ["agent"] }, chat(["escalated"]), pool), "tess");
  assert.equal(pickAssignee({ ...rules, levels: ["manager"] }, chat(["escalated"]), pool), "max");
  assert.equal(pickAssignee({ ...rules, levels: ["manager"] }, chat(["escalated"]), pool.slice(0, 2)), null);
});

test("members responsible for the website are asked before a less loaded colleague", () => {
  const plain: RoutingRules = { routing: {}, agentOnlyTags: [] };
  const team = [agent("ada", { open: 3 }), agent("carl", { open: 0 })];
  assert.equal(pickForWebsite(plain, chat(), team, ["ada"]), "ada");
  assert.equal(pickForWebsite(plain, chat(), team, []), "carl", "nobody responsible: assigned as before");
});

test("when no responsible member is free the rest of the team is asked, then nobody", () => {
  const plain: RoutingRules = { routing: {}, agentOnlyTags: [] };
  assert.equal(
    pickForWebsite(plain, chat(), [agent("ada", { open: 5 }), agent("carl", { open: 4 })], ["ada"]),
    "carl",
    "responsible member at capacity",
  );
  assert.equal(pickForWebsite(plain, chat(), [agent("carl")], ["ada"]), "carl", "responsible member not online");
  assert.equal(
    pickForWebsite(plain, chat(), [agent("ada", { open: 5 }), agent("carl", { open: 5 })], ["ada"]),
    null,
    "everyone full: shared queue",
  );
});

test("responsibility does not widen a junior's role", () => {
  const team = [agent("jo", { level: "junior", capacity: 3 }), agent("tess", { open: 2 })];
  assert.equal(pickForWebsite(rules, chat([], "URGENT"), team, ["jo"]), "tess");
  assert.equal(pickForWebsite(rules, chat(["api"]), team, ["jo"]), "tess", "technical topic");
  assert.equal(pickForWebsite(rules, chat([], "URGENT"), [agent("jo", { level: "junior" })], ["jo"]), null);
  assert.equal(pickForWebsite(rules, chat(), team, ["jo"]), "jo", "an ordinary chat still goes to the responsible junior");
});

test("topic routing still decides among the responsible members", () => {
  assert.equal(
    pickForWebsite(rules, chat(["billing"]), [agent("ann", { open: 2 }), agent("dee"), agent("cy")], ["ann", "dee"]),
    "ann",
  );
});

test("the agent of the property is asked first, then the website's people, then the rest", () => {
  const plain: RoutingRules = { routing: {}, agentOnlyTags: [] };
  const team = [agent("sam", { open: 4 }), agent("ada", { open: 1 }), agent("carl")];
  assert.equal(pickForWebsite(plain, chat(), team, ["ada"], "sam"), "sam", "available, so ahead of the less loaded ones");
  assert.equal(
    pickForWebsite(plain, chat(), [agent("sam", { open: 5 }), ...team.slice(1)], ["ada"], "sam"),
    "ada",
    "at capacity: the website rule",
  );
  assert.equal(pickForWebsite(plain, chat(), team.slice(1), ["ada"], "sam"), "ada", "not online: the website rule");
  assert.equal(
    pickForWebsite(plain, chat(["escalated"]), [agent("sam", { level: "junior" }), agent("ada")], [], "sam"),
    "ada",
    "a junior property agent does not take what was passed upward",
  );
});

test("most free places wins, not fewest open conversations", () => {
  assert.equal(
    pickAssignee(rules, chat(), [agent("ann", { open: 1, capacity: 2 }), agent("bob", { open: 3, capacity: 9 })]),
    "bob",
  );
});
