import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createEvent, eventInput } from "@/lib/calendar/events";
import { closeDb, workspaceDb, type WorkspaceDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mergeContacts } from "@/lib/records/duplicates";
import { createRecord } from "@/lib/records/engine";
import { erasePerson } from "@/lib/records/erase";
import { convertLead } from "@/lib/records/leads";
import { readTimeline } from "@/lib/records/timeline";
import { createLeadFrom, linkPerson, newLeadInput, readPerson, type Asker } from "@/lib/support/conversation-person";
import { ESCALATED_TAG, supportPermissions, type SupportLevel } from "@/lib/support/permissions";
import { appendMessage, createTicket } from "@/lib/support/tickets";
import { contextOf, makePerson, makeRole, removeWorkspaces } from "@/tests/support/people";
import { supportWorld } from "@/tests/support/support";

type World = Awaited<ReturnType<typeof supportWorld>>;
let world: World;
let db: WorkspaceDb;
let ana: Asker;
let ben: Asker;
let juna: Asker;
let boss: Asker;
let homeId = "";

const asker = async (
  name: string,
  level: SupportLevel,
  roleIds: string[],
  kind: "ADMIN" | "REGULAR" = "REGULAR",
): Promise<Asker> => {
  const id = await makePerson(world.workspaceId, kind, { name, roleIds, supportLevel: level });
  return { context: await contextOf(id, world.workspaceId), permissions: supportPermissions(level, kind === "ADMIN") };
};

/** A conversation as the chat makes it, with the visitor's first words. */
const talk = async (over: Record<string, unknown> = {}, words = "Is the garden shared?") => {
  const { id } = await createTicket(world.tenant, { subject: words, channel: "CHAT" });
  await appendMessage(world.tenant, id, { authorType: "VISITOR", body: words });
  await db.supportTicket.update({ where: { id }, data: { assigneeId: null, ...over } });
  return id;
};
const ticketOf = (id: string) => db.supportTicket.findUniqueOrThrow({ where: { id } });
const status = (code: number) => (error: { status?: number }) => error.status === code;
const lead = (over: Record<string, unknown>) => newLeadInput.parse({ name: "Priya Raman", ...over });

before(async () => {
  world = await supportWorld("Conversation people");
  db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB" } });
  const role = await makeRole(world.workspaceId, "Agent");
  ana = await asker("Ana", "agent", [role]);
  ben = await asker("Ben", "agent", [role]);
  juna = await asker("Juna", "junior", [role]);
  boss = await asker("Bo", "manager", [], "ADMIN");
  const home = await db.property.create({
    data: {
      ...{ workspaceId: world.workspaceId, name: "14 Harbour Street", area: "Old Town", currency: "GBP", price: 450000 },
      ...{ status: "ACTIVE", hideAddress: true, assignedToId: ana.context.user.id, createdById: ana.context.user.id },
      ...{ publicSlug: `house-old-town-${world.tenant.websiteId}aaaaaaaa`, publishedAt: new Date() },
    },
  });
  homeId = home.id;
});

after(async () => {
  await removeWorkspaces(world.workspaceId);
  await closeQueue();
  await closeDb();
});

test("a lead made from a conversation takes over what the visitor said, their home and their agreement", async () => {
  const visitor = await db.supportVisitor.create({
    data: {
      ...{ workspaceId: world.workspaceId, websiteId: world.tenant.websiteId, name: "Priya", phone: "020 7946 0958" },
      ...{ wantsCall: true, consentText: "You may call me about this home.", consentAt: new Date() },
    },
  });
  const id = await talk({ visitorId: visitor.id, requesterName: "Priya", propertyId: homeId });
  const known = await readPerson(ana, id);
  assert.equal(known.person, null);
  assert.equal(known.known.message, "Is the garden shared?");
  assert.deepEqual([known.may.createLead, known.may.book], [true, false]);
  assert.deepEqual([known.home?.name, known.home?.addressHidden], ["14 Harbour Street", true]);

  const made = await createLeadFrom(ana, id, lead({ phone: "020 7946 0958", wants: "BUY", message: known.known.message }));
  const row = await db.lead.findUniqueOrThrow({ where: { id: made.id } });
  assert.deepEqual([row.source, row.propertyId, row.assignedToId], ["Website chat", homeId, ana.context.user.id]);
  const consent = await db.consent.findFirstOrThrow({ where: { recordId: made.id } });
  assert.deepEqual([consent.channel, consent.allowed, consent.wording], ["CALL", true, "You may call me about this home."]);
  const ticket = await ticketOf(id);
  assert.deepEqual([ticket.leadId, ticket.requesterName, ticket.requesterPhone], [made.id, "Priya", row.phone]);
  const linked = await readPerson(ana, id);
  assert.deepEqual([linked.person?.slug, linked.person?.name, linked.may.createLead], ["leads", "Priya Raman", false]);
  await assert.rejects(createLeadFrom(ana, id, lead({ phone: "020 7946 0000" })), status(409));
});

test("two people pressing the button at once make one lead", async () => {
  const id = await talk();
  const tries = await Promise.allSettled(
    [ana, boss].map((who) => createLeadFrom(who, id, lead({ name: "Twice Asked", email: "twice@example.com" }))),
  );
  assert.deepEqual(tries.map((entry) => entry.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(await db.lead.count({ where: { name: "Twice Asked" } }), 1);
});

test("a person with the same address is suggested, linked by hand, and taken off again", async () => {
  const contactId = await createRecord(ana.context, DEFINITIONS.contacts, { name: "Omar Haddad", emails: ["omar@example.com"] });
  const id = await talk({ requesterEmail: "Omar@example.com" });
  const guess = await readPerson(ana, id);
  assert.equal(guess.person, null);
  assert.deepEqual(
    guess.suggestions.map((match) => [match.slug, match.name]),
    [["contacts", "Omar Haddad"]],
  );
  await linkPerson(ana, id, { slug: "contacts", id: contactId });
  assert.deepEqual((await readPerson(ana, id)).person, {
    ...{ slug: "contacts", id: contactId, name: "Omar Haddad", email: "omar@example.com", phone: null, agent: "Ana" },
  });
  const words = await readTimeline(ana.context, DEFINITIONS.contacts, contactId, undefined, undefined, ana.permissions);
  assert.ok(words.entries.some((entry) => entry.kind === "conversation" && entry.ticketId === id));
  assert.ok(words.entries.some((entry) => entry.kind === "change" && entry.action === "linked"));
  // Without a support level the conversation stays out of the timeline.
  const plain = await readTimeline(ana.context, DEFINITIONS.contacts, contactId, undefined, "conversation");
  assert.deepEqual(plain.entries, []);
  await linkPerson(ana, id, null);
  assert.equal((await ticketOf(id)).contactId, null);
});

test("someone who may not open the linked person learns only that there is one", async () => {
  const contactId = await createRecord(ana.context, DEFINITIONS.contacts, { name: "Private Client", phones: ["+442079460111"] });
  const id = await talk({ requesterPhone: "+44 20 7946 0111" });
  assert.deepEqual((await readPerson(ben, id)).suggestions, []);
  await assert.rejects(linkPerson(ben, id, { slug: "contacts", id: contactId }), status(404));
  await linkPerson(ana, id, { slug: "contacts", id: contactId });
  const seen = await readPerson(ben, id);
  assert.deepEqual([seen.person, seen.hidden, seen.related, seen.viewings, seen.may.book], [null, true, [], [], false]);
  assert.ok(!JSON.stringify(seen).includes("Private Client"));
  await assert.rejects(linkPerson(ben, id, null), status(403));
});

test("a junior reads no person of a colleague's or passed-on conversation, and sees no such earlier ones", async () => {
  const taken = await talk({ assigneeId: ana.context.user.id, requesterEmail: "same@example.com" });
  const passed = await talk({ tags: [ESCALATED_TAG], requesterEmail: "same@example.com" });
  const free = await talk({ requesterEmail: "same@example.com" });
  const now = await talk({ requesterEmail: "same@example.com" });
  for (const id of [taken, passed]) {
    await assert.rejects(readPerson(juna, id), status(403));
    await assert.rejects(createLeadFrom(juna, id, lead({ email: "same@example.com" })), status(403));
    await assert.rejects(linkPerson(juna, id, null), status(403));
  }
  assert.deepEqual(
    (await readPerson(juna, now)).earlier.map((entry) => entry.id),
    [free],
  );
  assert.equal((await readPerson(ana, now)).earlier.length, 3);
});

test("viewings, requests and deals of the person are listed, also after the lead became a contact and was merged", async () => {
  const id = await talk({ propertyId: homeId });
  const { id: leadId } = await createLeadFrom(ana, id, lead({ name: "Grace Okafor", email: "grace@example.com" }));
  const start = new Date(Date.now() + 86_400_000);
  start.setUTCHours(10, 0, 0, 0);
  await createEvent(
    ana.context,
    eventInput.parse({
      ...{ type: "VIEWING", startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 1_800_000).toISOString() },
      ...{ leadId, propertyId: homeId, agentIds: [ana.context.user.id] },
    }),
  );
  const before = await readPerson(ana, id);
  assert.deepEqual(
    before.viewings.map((viewing) => viewing.property),
    ["14 Harbour Street"],
  );
  const { contactId } = await convertLead(ana.context, leadId, { request: true });
  const then = await readPerson(ana, id);
  assert.deepEqual([then.person?.slug, then.person?.id, then.viewings.length], ["contacts", contactId, 1]);
  assert.deepEqual(then.related.map((group) => group.label).sort(), ["relatedLeads", "relatedRequests"]);
  const other = await createRecord(boss.context, DEFINITIONS.contacts, { name: "Grace O.", emails: ["g@example.com"] });
  await mergeContacts(boss.context, other, contactId, []);
  assert.equal((await readPerson(boss, id)).person?.id, other);
});

test("cards sent in the conversation are on the person's timeline", async () => {
  const id = await talk();
  const { id: leadId } = await createLeadFrom(ana, id, lead({ name: "Card Reader", email: "cards@example.com" }));
  const message = await appendMessage(world.tenant, id, { authorType: "AGENT", authorUserId: ana.context.user.id, body: "Here" });
  await db.supportMessage.update({ where: { id: message.id }, data: { propertyIds: [homeId] } });
  const { entries } = await readTimeline(ana.context, DEFINITIONS.leads, leadId, undefined, "conversation", ana.permissions);
  const sent = entries.find((entry) => entry.kind === "conversation" && entry.homes.length);
  assert.ok(sent?.kind === "conversation");
  assert.deepEqual([sent.homes, sent.by], [["Old Town"], "Ana"]);
});

test("erasing the person empties their conversations and keeps the count", async () => {
  const id = await talk(
    { requesterEmail: "forget@example.com", visitorKey: "visitor-forget", summary: { text: "Wants a garden" } },
    "I am Forget Me, call 020 7946 0777",
  );
  const other = await talk({ visitorKey: "visitor-forget" }, "Also from me");
  const typed = await talk({ requesterPhone: "(020) 7946-0777" }, "My number is there");
  const stranger = await talk({ requesterEmail: "stay@example.com" }, "I stay");
  const made = await createLeadFrom(ana, id, lead({ name: "Forget Me", email: "forget@example.com", phone: "020 7946 0777" }));
  await erasePerson(boss.context, DEFINITIONS.leads, made.id);
  for (const one of [id, other, typed]) {
    const row = await ticketOf(one);
    assert.deepEqual(
      [row.requesterName, row.requesterEmail, row.requesterPhone, row.visitorKey, row.summary, row.subject],
      [null, null, null, null, null, "Erased conversation"],
    );
    assert.equal(await db.supportMessage.count({ where: { ticketId: one } }), 0);
  }
  assert.equal(await db.supportMessage.count({ where: { ticketId: stranger } }), 1);
});
