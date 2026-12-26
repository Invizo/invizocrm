import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { bookViewing, readChoice } from "@/lib/intake/answer";
import { readIntake, renewHook, saveAnswer, savePortal, takeMail } from "@/lib/intake/connections";
import { forgetEnquiries, readEnquiries, storeEnquiries } from "@/lib/intake/receive";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { unpackPayload } from "@/lib/outbox/queue";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

let workspace: string, elsewhere: string, admin: string, home: string, token: string;
const other = { from: "Portal <leads@portal.example>" };
const mail = (lines: string[], subject = "New enquiry", from = other.from) =>
  Buffer.from(
    [
      `From: ${from}`,
      "To: office@example.com",
      `Subject: ${subject}`,
      `Message-ID: <${stamp()}@portal.example>`,
      "",
      ...lines,
    ].join("\r\n"),
  );
const person = (name = "Sam Reed") => ({ name, email: `sam-${stamp()}@example.com` });
const enquiry = (who: { name: string; email: string }, reference = "H-100", message = "Can I see it?") =>
  mail([`Name: ${who.name}`, `Email: ${who.email}`, `Reference: ${reference}`, `Message: ${message}`]);
const db = () => workspaceDb(workspace);

before(async () => {
  workspace = await makeWorkspace("Intake agency");
  elsewhere = await makeWorkspace("Intake elsewhere");
  admin = await makePerson(workspace, "ADMIN", { name: "Ana Agent" });
  const { id } = await db().property.create({
    data: {
      ...{ workspaceId: workspace, name: "Garden house", listingNumber: "H-100", type: "house", status: "ACTIVE" },
      ...{
        purpose: "SALE",
        currency: "USD",
        city: "Lisbon",
        assignedToId: admin,
        publishedAt: new Date(),
        publicSlug: `garden-house-${stamp()}`,
      },
    },
  });
  home = id;
  token = (await readIntake(await contextOf(admin, workspace))).hook.split("/").at(-1)!;
});
after(async () => {
  await removeWorkspaces(workspace, elsewhere);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a wrong address takes nothing, and the same email twice is one lead", async () => {
  const who = person();
  const raw = enquiry(who);
  assert.equal(await takeMail("nobody", raw), false);
  assert.equal(await db().enquiry.count(), 0);
  assert.equal(await takeMail(token, raw), true);
  assert.equal(await takeMail(token, raw), true);
  await Promise.all([readEnquiries(workspace), readEnquiries(workspace)]);
  const leads = await db().lead.findMany({ where: { email: who.email } });
  assert.equal(leads.length, 1);
  assert.deepEqual([leads[0].propertyId, leads[0].assignedToId], [home, admin]);
  assert.equal(await workspaceDb(elsewhere).lead.count(), 0);
  // The answer is off until an admin turns it on.
  assert.equal(await db().outboxMessage.count({ where: { purpose: "first_answer" } }), 0);
});

test("an email nobody can read waits for a person with its text, and admins hear of it once", async () => {
  await takeMail(token, mail(["Somebody asked something, see our website."], "Odd one"));
  await takeMail(token, mail(["Name: Kim", "Phone: 12", "Phone: 13"], "Odd two"));
  await readEnquiries(workspace);
  const waiting = await db().enquiry.findMany({ where: { status: "REVIEW" } });
  assert.equal(waiting.length, 2);
  assert.ok(waiting.some((row) => JSON.stringify(row.original).includes("Somebody asked something")));
  assert.equal(await db().notification.count({ where: { kind: "enquiry_review" } }), 1);
  await forgetEnquiries(new Date(Date.now() + 200 * 86_400_000));
  assert.equal(await db().enquiry.count({ where: { status: "REVIEW" } }), 2);
});

test("the same enquiry by the portal's interface and by email is one lead", async () => {
  const who = person("Lee Moran");
  const by = await contextOf(admin, workspace);
  const { id } = await savePortal(by, null, { name: "Portal", pullUrl: "", secret: "", active: true });
  await storeEnquiries(workspace, [
    {
      via: "portal",
      key: `p-${stamp()}`,
      connectionId: id,
      original: { text: "", json: { id: "1", ...who, propertyReference: "H-100" } },
    },
  ]);
  await readEnquiries(workspace);
  await takeMail(token, enquiry(who));
  await readEnquiries(workspace);
  assert.equal(await db().lead.count({ where: { email: who.email } }), 1);
  assert.equal(await db().enquiry.count({ where: { status: "DOUBLE" } }), 1);
});

test("the first answer goes once, only with consent and a home on the market, and its link books one viewing", async () => {
  const by = await contextOf(admin, workspace);
  const view = await readIntake(by);
  await saveAnswer(by, { on: true, subject: view.answer.subject, text: view.answer.text });
  const send = async (who: { name: string; email: string }) => {
    await takeMail(token, enquiry(who));
    await readEnquiries(workspace);
    return db().outboxMessage.findMany({ where: { purpose: "first_answer", toAddress: who.email } });
  };
  const said = person("Noa Lind");
  await db().blockedAddress.create({ data: { workspaceId: workspace, channel: "EMAIL", value: said.email } });
  assert.equal((await send(said)).length, 0);
  assert.equal((await send(person("see evil.example"))).length, 0);

  const [answer] = await send(person("Mia Holt"));
  assert.ok(answer);
  const text = JSON.stringify(unpackPayload(answer.id, answer.payload!));
  const link = text.match(/token=([\w-]+)/)![1];
  assert.ok(!text.includes("{" + "contact"));
  const { times } = await readChoice(link);
  const first = await bookViewing(link, new Date(times[0]));
  assert.deepEqual(await bookViewing(link, new Date(times[1])), first);
  assert.equal(await db().event.count({ where: { propertyId: home } }), 1);

  const [second] = await send(person("Tia Berg"));
  const late = JSON.stringify(unpackPayload(second.id, second.payload!)).match(/token=([\w-]+)/)![1];
  await db().property.update({ where: { id: home }, data: { status: "SOLD" } });
  await assert.rejects(readChoice(late));
  await assert.rejects(readChoice("made-up"));
  assert.equal((await send(person("Ola Dahl"))).length, 0);
});

test("a renewed address ends the old one, and only admins reach these settings", async () => {
  const regular = await contextOf(await makePerson(workspace), workspace);
  await assert.rejects(readIntake(regular));
  await assert.rejects(renewHook(regular));
  await renewHook(await contextOf(admin, workspace));
  assert.equal(await takeMail(token, enquiry(person())), false);
});

test("test workspaces stay apart", async () => {
  assert.equal(await systemDb().enquiry.count({ where: { workspaceId: elsewhere } }), 0);
});
