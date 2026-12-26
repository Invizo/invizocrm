import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { changeMailbox, connectImap, disconnectMailbox, readMailboxes } from "@/lib/mailbox/accounts";
import { changeDraft, createDraft, listDrafts, readDraft, sendDraft, undoSend } from "@/lib/mailbox/drafts";
import { searchMail } from "@/lib/mailbox/on-records";
import { changeMessage, listThreads, readMessage, readThread } from "@/lib/mailbox/read";
import { syncMailbox } from "@/lib/mailbox/sync";
import { runOutbox } from "@/lib/outbox/run";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { erasePerson } from "@/lib/records/erase";
import { readTimeline } from "@/lib/records/timeline";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { rawMail, startMailServer } from "@/tests/support/mail-server";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces, stamp as newStamp } from "@/tests/support/people";

const stamp = newStamp();
const guest = `guest-${stamp}@example.com`;
const friend = `friend-${stamp}@example.com`;
const own = `ann-${stamp}@example.com`;
const info = `info-${stamp}@example.com`;
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

let server: Awaited<ReturnType<typeof startMailServer>>;
let workspace = "";
let other = "";
let ann: CrmContext;
let bob: CrmContext;
let stranger: CrmContext;
let contact = "";
let personal = "";
let shared = "";

const inbox = (view: CrmContext, mailbox: string, more: object = {}) =>
  listThreads(view, { mailbox, view: "inbox", state: "open", q: "", page: 0, ...more });
const mailOn = async (view: CrmContext) =>
  (await readTimeline(view, DEFINITIONS.contacts, contact, undefined, "mail")).entries.filter((entry) => entry.kind === "mail");
const search = (view: CrmContext, words: string) => workspaceTx(view.workspaceId, (db) => searchMail(db, view, words, 10));
const connect = (by: CrmContext, address: string, isShared: boolean) =>
  connectImap(by, {
    ...{ address, user: own, password: server.state.password, shared: isShared, days: 30 },
    ...{ imap: server.imap, smtp: server.smtp },
  });

before(async () => {
  server = await startMailServer({ user: own, password: `pass-${stamp}` });
  workspace = await makeWorkspace("Mailboxes");
  other = await makeWorkspace("Other office");
  const role = await makeRole(workspace, "Agent");
  ann = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ann Own" }), workspace);
  bob = await contextOf(await makePerson(workspace, "ADMIN", { name: "Bob Colleague", roleIds: [role] }), workspace);
  stranger = await contextOf(await makePerson(other, "ADMIN", { name: "Zoe Else" }), other);
  await server.add(
    "INBOX",
    rawMail({
      id: "a1",
      from: `Gwen Guest <${guest}>`,
      to: own,
      subject: "The garden flat",
      text: "Is the lemon tree part of it?",
      at: ago(5),
    }),
  );
  await server.add(
    "INBOX",
    rawMail({
      id: "b1",
      from: `Fred Friend <${friend}>`,
      to: own,
      subject: "Dinner on Sunday",
      text: "Bring the marzipan.",
      at: ago(4),
    }),
  );
  await server.add(
    "Sent",
    rawMail({
      id: "a2",
      from: own,
      to: guest,
      subject: "Re: The garden flat",
      text: "Yes, the lemon tree stays.",
      answers: "a1",
      at: ago(3),
    }),
  );
  await server.add("INBOX", rawMail({ id: "old", from: friend, to: own, subject: "Long ago", text: "Old", at: ago(24 * 60) }));
});
after(async () => {
  await server.close();
  await removeWorkspaces();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a wrong password is told at once and nothing is kept", async () => {
  await assert.rejects(
    connectImap(ann, {
      ...{ address: own, user: own, password: "wrong", shared: false, days: 30, imap: server.imap, smtp: server.smtp },
    }),
    /Reading mail did not work/,
  );
  assert.equal((await readMailboxes(ann)).mailboxes.length, 0);
});

test("the first sync brings conversations from the start date on", async () => {
  await connect(ann, own, false);
  personal = (await readMailboxes(ann)).mailboxes[0]!.id;
  await syncMailbox(workspace, personal);
  const { threads } = await inbox(ann, personal);
  assert.deepEqual(
    threads.map((thread) => thread.subject),
    ["Dinner on Sunday", "Re: The garden flat"],
  );
  assert.equal(threads[1]!.count, 2);
  const [box] = (await readMailboxes(ann)).mailboxes;
  assert.equal(box!.state, "works");
  assert.equal(box!.firstSync, false);
  const stored = await systemDb().outsideAccount.findFirstOrThrow({ where: { workspaceId: workspace } });
  assert.ok(!stored.access.includes(server.state.password), "the password is stored encrypted");
});

test("nobody else sees a mailbox, and unknown senders stay with its owner", async () => {
  assert.equal((await readMailboxes(bob)).mailboxes.length, 0);
  await assert.rejects(inbox(bob, personal));
  const id = (await inbox(ann, personal)).threads.find((thread) => thread.subject === "Dinner on Sunday")!.id;
  await assert.rejects(readThread(bob, id), /not found|does not exist|gone/i);
  await assert.rejects(readMessage(bob, id, false));
  assert.equal((await search(bob, "Dinner")).length, 0);
  assert.equal((await search(ann, "Dinner")).length, 1);
  assert.equal((await search(stranger, "Dinner")).length, 0);
  // Its text was not kept, but can be read.
  const row = await systemDb().mailMessage.findFirstOrThrow({ where: { workspaceId: workspace, id } });
  assert.equal(row.text, null);
  assert.match((await readMessage(ann, id, false)).text, /marzipan/);
});

test("saving a sender as a contact brings the earlier conversation to its timeline", async () => {
  contact = await createRecord(ann, DEFINITIONS.contacts, { name: "Gwen Guest", emails: [guest] });
  await syncMailbox(workspace, personal);
  const [entry] = await mailOn(bob);
  assert.ok(entry && entry.kind === "mail");
  assert.equal(entry.count, 2);
  assert.match(entry.snippet, /lemon tree stays/);
  assert.equal((await search(bob, "lemon"))[0]?.href, `/mail?message=${entry.messageId}`);
  const thread = await readThread(bob, entry.messageId);
  assert.equal(thread.reads, false);
  await assert.rejects(changeMessage(bob, entry.messageId, { isPrivate: true }), /Only the people/);
});

test("what is private is on no record and in no colleague's search", async () => {
  const [entry] = await mailOn(ann);
  assert.ok(entry?.kind === "mail");
  const { messageId } = entry;
  await changeMessage(ann, messageId, { isPrivate: true, scope: "thread" });
  for (const view of [bob]) {
    assert.equal((await mailOn(view)).length, 0);
    assert.equal((await search(view, "lemon")).length, 0);
    await assert.rejects(readMessage(view, messageId, false));
  }
  assert.equal((await search(ann, "lemon")).length, 1, "the owner still finds it");
  await changeMessage(ann, messageId, { isPrivate: false, scope: "thread" });
  assert.equal((await search(bob, "lemon")).length, 1);
  await changeMailbox(ann, personal, { privateAddresses: [guest] });
  assert.equal((await search(bob, "lemon")).length, 0);
  assert.equal((await search(bob, guest)).length, 0);
  assert.equal((await mailOn(bob)).length, 0);
  await changeMailbox(ann, personal, { privateAddresses: [], visibility: "owner" });
  assert.equal((await search(bob, "lemon")).length, 0);
  await changeMailbox(ann, personal, { visibility: "record" });
  assert.equal((await mailOn(bob)).length, 1);
});

test("the connection may break and the server may renumber: nothing is lost and nothing is double", async () => {
  await server.add(
    "INBOX",
    rawMail({
      id: "a3",
      from: guest,
      to: own,
      subject: "Re: The garden flat",
      text: "Then I would like to see it.",
      answers: "a2",
      at: ago(2),
    }),
  );
  server.drop();
  await syncMailbox(workspace, personal);
  const count = () => systemDb().mailMessage.count({ where: { mailboxId: personal } });
  assert.equal(await count(), 4);
  assert.equal((await inbox(ann, personal)).threads[0]!.count, 3);
  server.renumber("INBOX");
  await server.add("INBOX", rawMail({ id: "c1", from: friend, to: own, subject: "New number", text: "Hello again", at: ago(1) }));
  await syncMailbox(workspace, personal);
  assert.equal(await count(), 5);
  const id = (await inbox(ann, personal, { q: "Dinner" })).threads[0]!.id;
  assert.match((await readMessage(ann, id, false)).text, /marzipan/, "read under its new number");
});

test("an answer goes out in its conversation, can be taken back, and is filed as sent", async () => {
  const thread = (await inbox(ann, personal, { q: "garden" })).threads[0]!;
  const draft = await createDraft(ann, { mode: "reply", messageId: thread.id });
  assert.deepEqual(draft.to, [guest]);
  await changeDraft(ann, draft.id, { body: "Tomorrow at ten?" });
  await assert.rejects(readDraft(bob, draft.id));
  await sendDraft(ann, draft.id, {});
  await runOutbox(workspace);
  assert.equal(server.sent.length, 0, "not before the seconds to undo are over");
  assert.equal((await undoSend(ann, draft.id)).state, "draft");
  await runOutbox(workspace, new Date(Date.now() + 60_000));
  assert.equal(server.sent.length, 0);
  await sendDraft(ann, draft.id, {});
  await runOutbox(workspace, new Date(Date.now() + 60_000));
  assert.equal(server.sent.length, 1);
  const [letter] = server.sent;
  assert.deepEqual(letter!.to, [guest]);
  assert.match(letter!.raw, /In-Reply-To: <a3>/i);
  assert.match(letter!.raw, /Tomorrow at ten\?/);
  assert.equal(server.state.appended, 1);
  await syncMailbox(workspace, personal);
  assert.equal((await inbox(ann, personal, { q: "garden" })).threads[0]!.count, 4);
  await assert.rejects(readDraft(ann, draft.id));
});

test("a refused message stays as a draft with the reason", async () => {
  server.state.refuse = "550 5.1.1 No such person here";
  const draft = await createDraft(ann, { mode: "new", mailboxId: personal });
  await changeDraft(ann, draft.id, { to: [`nobody-${stamp}@example.com`], subject: "Hello", body: "Are you there?" });
  await sendDraft(ann, draft.id, {});
  await runOutbox(workspace, new Date(Date.now() + 60_000));
  const kept = await readDraft(ann, draft.id);
  assert.equal(kept.state, "draft");
  assert.equal(kept.body, "Are you there?");
  assert.ok(kept.error);
  const told = await systemDb().notification.count({ where: { workspaceId: workspace, kind: "mail_not_sent" } });
  assert.equal(told, 1);
  server.state.refuse = null;
  await sendDraft(ann, draft.id, {});
  await runOutbox(workspace, new Date(Date.now() + 60_000));
  assert.equal(server.sent.length, 2);
});

test("two people share a mailbox: who answers is seen, and new senders become one lead", async () => {
  await connect(ann, info, true);
  shared = (await readMailboxes(ann)).mailboxes.find((box) => box.shared)!.id;
  await assert.rejects(inbox(bob, shared), "chosen people only");
  await changeMailbox(ann, shared, { memberIds: [ann.access.userId, bob.access.userId], makeLeads: true });
  await syncMailbox(workspace, shared);
  const leads = () => systemDb().lead.findMany({ where: { workspaceId: workspace } });
  assert.equal((await leads()).length, 0, "older messages make no leads");
  const buyer = `buyer-${stamp}@example.com`;
  const later = (hours: number) => new Date(Date.now() + hours * 1000);
  await server.add(
    "INBOX",
    rawMail({
      id: "l1",
      from: `Lena Buyer <${buyer}>`,
      to: info,
      subject: "Two bedrooms",
      text: "Do you have any?",
      at: later(2),
    }),
  );
  await server.add(
    "INBOX",
    rawMail({ id: "l2", from: buyer, to: info, subject: "Two bedrooms again", text: "Anyone?", at: later(3) }),
  );
  await server.add(
    "INBOX",
    rawMail({
      id: "n1",
      from: "News <news@example.com>",
      to: info,
      subject: "Weekly news",
      text: "News",
      at: later(4),
      extra: "List-Unsubscribe: <https://example.com/no>",
    }),
  );
  await syncMailbox(workspace, shared);
  const made = await leads();
  assert.deepEqual(
    made.map((lead) => lead.name),
    ["Lena Buyer"],
  );
  const row = (await inbox(bob, shared, { q: "Two bedrooms" })).threads.find((thread) => thread.subject === "Two bedrooms")!;
  assert.equal(row.people[0]?.name, "Lena Buyer");
  const draft = await createDraft(bob, { mode: "reply", messageId: row.id });
  assert.equal((await readThread(ann, row.id)).typing, "Bob Colleague");
  assert.equal((await readThread(bob, row.id)).typing, null);
  await changeDraft(bob, draft.id, { body: "Yes, three of them." });
  await sendDraft(bob, draft.id, {});
  const seen = await readThread(ann, row.id);
  assert.equal(seen.typing, null);
  assert.equal(seen.assignedTo, "Bob Colleague");
  await changeMessage(ann, row.id, { done: true });
  assert.ok(!(await inbox(bob, shared)).threads.some((thread) => thread.id === row.id));
  assert.ok((await inbox(bob, shared, { state: "done" })).threads.some((thread) => thread.id === row.id));
});

test("an email of someone who left before its time does not go out", async () => {
  const works = (deactivatedAt: Date | null) =>
    systemDb().membership.updateMany({ where: { workspaceId: workspace, userId: bob.access.userId }, data: { deactivatedAt } });
  const before = server.sent.length;
  await works(new Date());
  await runOutbox(workspace, new Date(Date.now() + 60_000));
  assert.equal(server.sent.length, before);
  await works(null);
  const { drafts } = await listDrafts(bob);
  assert.equal(drafts[0]?.state, "draft");
  assert.match(drafts[0]?.error ?? "", /may not send/);
});

test("withdrawn access stops the reading, and the messages stay", async () => {
  const right = server.state.password;
  server.state.password = "changed";
  await syncMailbox(workspace, personal);
  const state = async () => (await readMailboxes(ann)).mailboxes.find((box) => box.id === personal)!.state;
  assert.equal(await state(), "failing", "once may be chance");
  await syncMailbox(workspace, personal, {}, new Date(Date.now() + 11 * 60_000));
  assert.equal(await state(), "broken");
  assert.ok((await inbox(ann, personal)).threads.length > 0);
  server.state.password = right;
  await connect(ann, own, false);
  await syncMailbox(workspace, personal);
  assert.equal(await state(), "works");
});

test("erasing a person takes their mail, and disconnecting takes the access", async () => {
  await erasePerson(ann, DEFINITIONS.contacts, contact);
  assert.equal((await search(ann, "lemon")).length, 0);
  await disconnectMailbox(ann, personal, true);
  assert.ok((await systemDb().mailMessage.count({ where: { mailboxId: personal } })) > 0);
  const access = await systemDb().outsideAccount.findMany({ where: { workspaceId: workspace, mail: true } });
  assert.ok(!access.some((account) => account.userId === ann.access.userId && account.address === own));
  await disconnectMailbox(ann, shared, false);
  assert.equal(await systemDb().mailMessage.count({ where: { mailboxId: shared } }), 0);
});
