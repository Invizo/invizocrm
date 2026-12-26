import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { queueMessage, type Draft } from "@/lib/outbox/queue";
import { runOutbox, sweepOutbox } from "@/lib/outbox/run";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { takeMailNotice } from "@/lib/mail/notices";
import { MAIL_SECRET } from "@/lib/mail/send";
import { encrypt } from "@/lib/security/encrypt";
import { mailsTo } from "@/tests/support/mail";
import { makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

let workspace: string;
before(async () => {
  workspace = await makeWorkspace("Outbox agency");
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

const address = () => `outbox-${stamp()}@example.com`;
const queue = (to: string, more: Partial<Draft> = {}) =>
  queueMessage(workspaceDb(workspace) as never, workspace, {
    ...{ purpose: "written", to, subject: "Hello", by: { id: null, name: "Ana" } },
    content: { kind: "mail", html: "<p>Hello</p>", text: "Hello" },
    ...more,
  });
const stateOf = (id: string) => systemDb().outboxMessage.findUniqueOrThrow({ where: { id } });

test("a message goes out once, however often it is queued and however many workers look", async () => {
  const to = address();
  const key = `once-${stamp()}`;
  const id = await queue(to, { key });
  assert.equal(await queue(to, { key }), null);
  await Promise.all([runOutbox(workspace), runOutbox(workspace), runOutbox(workspace)]);
  await runOutbox(workspace);
  assert.equal((await mailsTo(to)).length, 1);
  const row = await stateOf(id!);
  assert.deepEqual([row.status, row.payload], ["SENT", null]);
});

test("a consent withdrawn after queueing stops the message", async () => {
  const to = address();
  const id = await queue(to, { sendAfter: new Date(Date.now() + 60_000) });
  await workspaceTx(workspace, (db) =>
    db.blockedAddress.create({ data: { workspaceId: workspace, channel: "EMAIL", value: to } }).then(() => undefined),
  );
  await runOutbox(workspace, new Date(Date.now() + 120_000));
  const row = await stateOf(id!);
  assert.deepEqual([row.status, row.errorCode, row.payload], ["SKIPPED", "no_consent", null]);
  assert.equal((await mailsTo(to)).length, 0);
});

test("a notice without the right signature changes nothing", async () => {
  const to = address();
  const id = await queue(to);
  await runOutbox(workspace);
  const token = `token-${stamp()}`;
  await systemDb().mailService.create({
    data: {
      ...{ workspaceId: workspace, kind: "resend", active: false, hookToken: token },
      ...{ secret: encrypt("key", MAIL_SECRET), fromName: "Agency", fromEmail: "office@example.com" },
      hookSecret: encrypt(`whsec_${Buffer.from("the right secret").toString("base64")}`, MAIL_SECRET),
    } as never,
  });
  const body = JSON.stringify({ type: "email.bounced", data: { to: [to], email_id: "x", bounce: { type: "Permanent" } } });
  const headers = new Headers({
    "svix-id": "msg_1",
    "svix-timestamp": String(Math.floor(Date.now() / 1000)),
    "svix-signature": `v1,${Buffer.from("made up").toString("base64")}`,
  });
  assert.equal(await takeMailNotice(token, body, headers), false);
  assert.equal(await takeMailNotice("nobody", body, headers), false);
  assert.equal((await stateOf(id!)).status, "SENT");
  assert.equal(await systemDb().blockedAddress.count({ where: { workspaceId: workspace, value: to } }), 0);
});

test("an automated message waits for the end of the quiet hours, and the eleventh within a day is left out", async () => {
  const quiet = (from: number | null, to: number | null) =>
    systemDb().workspace.update({ where: { id: workspace }, data: { quietFrom: from, quietTo: to, timeZone: "UTC" } });
  const minute = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  await quiet((minute + 1380) % 1440, (minute + 60) % 1440);
  const to = address();
  const id = await queue(to, { quiet: true });
  await runOutbox(workspace);
  const waiting = await stateOf(id!);
  assert.deepEqual([waiting.status, waiting.errorCode], ["QUEUED", "quiet_hours"]);
  assert.ok(waiting.sendAfter > new Date(Date.now() + 50 * 60_000));
  assert.equal((await mailsTo(to)).length, 0);
  await quiet(null, null);
  const other = address();
  const ids: string[] = [];
  for (let at = 0; at < 11; at++) ids.push((await queue(other, { quiet: true }))!);
  await runOutbox(workspace);
  const states = await Promise.all(ids.map(stateOf));
  assert.equal(states.filter((row) => row.status === "SENT").length, 10);
  assert.deepEqual(
    states.filter((row) => row.status !== "SENT").map((row) => row.errorCode),
    ["too_many"],
  );
});

test("a message cut off while sending is not sent again by a mail server that cannot recognize it", async () => {
  await systemDb().mailService.deleteMany({ where: { workspaceId: workspace } });
  const to = address();
  const id = (await queue(to))!;
  await systemDb().outboxMessage.update({
    where: { id },
    data: { status: "SENDING", claimedAt: new Date(Date.now() - 3_600_000) },
  });
  await sweepOutbox();
  await runOutbox(workspace);
  assert.equal((await stateOf(id)).status, "UNKNOWN");
  assert.equal((await mailsTo(to)).length, 0);
});
