import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { cancelAppointment, moveAppointment, readAppointment } from "@/lib/calendar/appointment";
import { bookIn, createEvent } from "@/lib/calendar/events";
import { calendarFile, mailEvent, remindDue, sendReminder } from "@/lib/calendar/mail";
import { saveSchedule } from "@/lib/calendar/schedule";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { whenIn, wordsIn } from "@/lib/i18n/visitor-words";
import { closeQueue } from "@/lib/queue/jobs";
import { setConsent } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { listNotifications } from "@/lib/records/notifications";
import { makeHome } from "@/tests/support/homes";
import { attachmentText, lastMailTo } from "@/tests/support/mail";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

const { contacts } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
const status = (wanted: number) => (error: unknown) => (error as { status?: number }).status === wanted;
const inHours = (hours: number) => new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + hours * 3_600_000);

before(async () => {
  workspace = await makeWorkspace("Harbour Homes", { timeZone: "America/New_York" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  await saveSchedule(boss, boss.access.userId, {
    timeZone: "America/New_York",
    hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, [["00:00", "24:00"]]])) as never,
    bufferMinutes: 0,
    viewingMinutes: 30,
    noticeMinutes: 0,
  });
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

async function planned(start: Date) {
  const email = `visitor-${stamp()}@example.com`;
  const contactId = await createRecord(boss, contacts, { name: "Vic Visitor", emails: email });
  const eventId = await createEvent(boss, {
    type: "MEETING",
    name: "Meeting; talk, plan",
    place: "Office",
    startsAt: start,
    endsAt: new Date(start.getTime() + 1_800_000),
    contactIds: [contactId],
    force: true,
  });
  return { email, contactId, eventId };
}
const tokenIn = (text: string) => /appointment\?token=([\w-]+)/.exec(text)![1];

test("the calendar file escapes text and folds long lines", async () => {
  const at = new Date("2026-06-03T14:00:00Z");
  const event = {
    id: "e1",
    name: "Viewing; 12, Elm",
    place: "Ü".repeat(60),
    startsAt: at,
    endsAt: at,
    createdAt: at,
    updatedAt: at,
  };
  const file = calendarFile(
    { ...event, status: "PLANNED" },
    { organizer: 'The "Best"', address: "office@example.com", attendee: "a@example.com" },
  );
  assert.match(file, /SUMMARY:Viewing\\; 12\\, Elm\r\n/);
  assert.match(file, /DTSTART:20260603T140000Z\r\n/);
  assert.match(file, /ORGANIZER;CN="The Best":mailto:office@example\.com\r\n/);
  for (const line of file.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, line);
  const planned = { startsAt: at, timeZone: "America/New_York" };
  assert.equal(whenIn("en", planned, await wordsIn("en", "visitor")), "Wednesday, June 3, 2026 at 10:00 AM EDT");
});

test("confirmation, new time and cancelling from the email", async () => {
  const { email, contactId, eventId } = await planned(inHours(48));
  const job = { workspaceId: workspace, eventId, guest: `contact:${contactId}` as const };
  assert.equal(await mailEvent({ ...job, kind: "booked" }), true);
  const mail = await lastMailTo(email);
  const token = tokenIn(mail.text);
  assert.deepEqual(
    mail.attachments.map((file) => file.filename),
    ["appointment.ics"],
  );

  const appointment = await readAppointment(token);
  assert.deepEqual([appointment.agency, appointment.place, appointment.agents], ["Harbour Homes", "Office", ["Ada"]]);
  await moveAppointment(token, new Date(appointment.times[5]));
  assert.equal((await readAppointment(token)).startsAt, appointment.times[5]);
  await assert.rejects(moveAppointment(token, new Date(Date.now() - 86_400_000)), status(409));

  await cancelAppointment(token);
  const event = await systemDb().event.findUniqueOrThrow({ where: { id: eventId } });
  assert.deepEqual([event.status, event.cancelledBy], ["CANCELLED", "Vic Visitor"]);
  const kinds = (await listNotifications(boss)).items.map((item) => [item.kind, item.by]);
  assert.deepEqual(kinds.slice(0, 2), [
    ["event_cancelled", "Vic Visitor"],
    ["event_moved", "Vic Visitor"],
  ]);
  await assert.rejects(readAppointment(token), status(410));
  await assert.rejects(cancelAppointment(token), status(410));
});

test("a link stops working when the event starts, and a made-up one never works", async () => {
  const { email, contactId, eventId } = await planned(inHours(24));
  await mailEvent({ workspaceId: workspace, eventId, guest: `contact:${contactId}`, kind: "booked" });
  const token = tokenIn((await lastMailTo(email)).text);
  await systemDb().event.update({ where: { id: eventId }, data: { startsAt: new Date(Date.now() - 60_000) } });
  await assert.rejects(readAppointment(token), status(410));
  await assert.rejects(readAppointment("made-up"), status(410));
});

test("a guest is written to in the language of the booking, staff are not", async () => {
  const { email, contactId, eventId } = await planned(inHours(48));
  await systemDb().event.update({ where: { id: eventId }, data: { language: "de" } });
  await systemDb().workspace.update({ where: { id: workspace }, data: { visitorLanguages: ["en", "de"] } });
  await mailEvent({ workspaceId: workspace, eventId, guest: `contact:${contactId}`, kind: "booked" });
  const mail = await lastMailTo(email);
  assert.match(mail.text, /Hallo|Guten Tag/);
  assert.doesNotMatch(mail.text, /Change or cancel|Hello/);
  assert.equal((await readAppointment(tokenIn(mail.text))).language, "de");
  await systemDb().workspace.update({ where: { id: workspace }, data: { visitorLanguages: ["en"] } });
});

test("nobody is written to after withdrawing consent", async () => {
  const { contactId, eventId } = await planned(inHours(30));
  await setConsent(boss, contacts, contactId, { channel: "EMAIL", allowed: false, source: "Email reply" });
  assert.equal(await mailEvent({ workspaceId: workspace, eventId, guest: `contact:${contactId}`, kind: "booked" }), false);
});

test("reminders go out once, to agent and contact, and again after a move", async () => {
  const start = inHours(72);
  const { eventId, contactId } = await planned(start);
  const minutesBefore = (minutes: number) => new Date(start.getTime() - minutes * 60_000);
  const mine = () => systemDb().eventReminder.findMany({ where: { eventId }, orderBy: { createdAt: "asc" } });
  await remindDue(minutesBefore(1500));
  assert.equal((await mine()).length, 0, "too early");
  await Promise.all([remindDue(minutesBefore(1439)), remindDue(minutesBefore(1439))]);
  assert.deepEqual(
    (await mine()).map((row) => row.person),
    [`contact:${contactId}`],
  );
  await remindDue(minutesBefore(59));
  await remindDue(minutesBefore(58));
  assert.deepEqual(
    (await mine()).map((row) => [row.person, row.minutes]),
    [
      [`contact:${contactId}`, 1440],
      [`user:${boss.access.userId}`, 60],
    ],
  );
  for (const row of await mine()) assert.equal(await sendReminder(workspace, row.id), true, row.person);
  const later = new Date(start.getTime() + 86_400_000);
  await systemDb().event.update({
    where: { id: eventId },
    data: { startsAt: later, endsAt: new Date(later.getTime() + 1_800_000) },
  });
  for (const row of await mine()) assert.equal(await sendReminder(workspace, row.id), false, "the old time is not announced");
  await remindDue(new Date(later.getTime() - 59 * 60_000));
  assert.equal((await mine()).length, 4);
});

test("an event booked inside the reminder time is not announced twice", async () => {
  const { eventId } = await planned(inHours(1));
  await remindDue();
  const people = await systemDb().eventReminder.findMany({ where: { eventId } });
  assert.deepEqual(
    people.filter((row) => row.minutes === 1440),
    [],
  );
});

test("agents are asked once how a viewing went", async () => {
  const start = new Date(Date.now() - 7_200_000);
  const event = await systemDb().event.create({
    data: {
      ...{ workspaceId: workspace, type: "VIEWING", name: "Viewing, 1 Elm St", timeZone: "America/New_York" },
      ...{ startsAt: start, endsAt: new Date(start.getTime() + 1_800_000), agentIds: [boss.access.userId] },
    },
  });
  await Promise.all([remindDue(), remindDue()]);
  await remindDue();
  const asked = (await listNotifications(boss)).items.filter((item) => item.kind === "feedback_due");
  assert.deepEqual(
    asked.map((item) => item.href),
    [`/calendar?event=${event.id}`],
  );
});

test("a lead gets the same emails, and a booking in the chat does not tell a hidden address", async () => {
  const email = `lead-${stamp()}@example.com`;
  const leadId = await createRecord(boss, DEFINITIONS.leads, { name: "Lea Lead", email });
  const property = await makeHome(workspace, "99 Hidden Lane", { area: "Foz", hideAddress: true });
  const start = inHours(72);
  const booked = await workspaceTx(workspace, (db) =>
    bookIn(
      db,
      { kind: "CHATBOT", id: null, name: "Chatbot" },
      {
        ...{ workspaceId: workspace, source: "chatbot", agentId: boss.access.userId, start },
        ...{ propertyId: property.id, leadId, requestKey: `chat:${stamp()}` },
      },
    ),
  );
  assert.ok(booked.booked);
  assert.equal(
    await mailEvent({ workspaceId: workspace, eventId: booked.event.id, guest: `lead:${leadId}`, kind: "booked" }),
    true,
  );
  const mail = await lastMailTo(email);
  const file = await attachmentText(mail.attachments[0]);
  assert.match(mail.text, /Foz/);
  assert.doesNotMatch(mail.text + mail.html + file, /Hidden/);
  const appointment = await readAppointment(tokenIn(mail.text));
  assert.doesNotMatch(JSON.stringify(appointment), /Hidden/);
  await cancelAppointment(tokenIn(mail.text));
  assert.equal((await systemDb().event.findUniqueOrThrow({ where: { id: booked.event.id } })).cancelledBy, "Lea Lead");
});
