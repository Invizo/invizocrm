import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";
import { lockedMinutes } from "@/lib/auth/lockout";
import { closeDb, systemDb } from "@/lib/db";
import { Browser } from "@/tests/support/browser";
import { lastMailTo, linkIn, mailsTo } from "@/tests/support/mail";
import { makePerson, makeWorkspace, PASSWORD, removeWorkspaces } from "@/tests/support/people";

let workspaceId = "";
before(async () => void (workspaceId = await makeWorkspace()));
after(async () => {
  await removeWorkspaces(workspaceId);
  await closeDb();
});

const person = async () => {
  const id = await makePerson(workspaceId, "REGULAR", { name: "Ana Agent", password: true });
  return systemDb().user.findUniqueOrThrow({ where: { id } });
};

/** The code an authenticator app shows for this address (RFC 6238, 30 seconds, 6 digits). */
function appCode(uri: string, at = Date.now()): string {
  const secret = new URL(uri).searchParams.get("secret")!;
  const bits = [...secret.replace(/=+$/, "")]
    .map((char) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("email and password sign in, and the open sign-up address is closed", async () => {
  const user = await person();
  const browser = new Browser();
  assert.equal((await browser.post("/sign-in/email", { email: user.email.toUpperCase(), password: PASSWORD })).status, 200);
  assert.equal((await browser.session())?.user.id, user.id);
  const signUp = await new Browser().post("/sign-up/email", { email: "new@example.com", password: PASSWORD, name: "New" });
  assert.equal(signUp.status, 404);
  assert.equal(await systemDb().user.count({ where: { email: "new@example.com" } }), 0);
});

test("unknown email and wrong password get the same answer, and both lock after five failures", async () => {
  const user = await person();
  const unknown = `nobody-${user.id}@example.com`;
  const answers = [];
  for (const email of [user.email, unknown]) {
    const browser = new Browser();
    const seen = [];
    for (let attempt = 0; attempt < 5; attempt += 1)
      seen.push(await browser.post("/sign-in/email", { email, password: "wrong password" }));
    seen.push(await browser.post("/sign-in/email", { email, password: "wrong password" }));
    answers.push(seen);
  }
  assert.deepEqual(answers[0], answers[1]);
  assert.deepEqual(
    answers[0].map((answer) => answer.status),
    [401, 401, 401, 401, 401, 429],
  );
  assert.match(String(answers[0][5].data?.message), /Too many attempts\. Try again in 15 minutes/);
  // The right password does not help during the lock.
  assert.equal((await new Browser().post("/sign-in/email", { email: user.email, password: PASSWORD })).status, 429);
});

test("the lock lasts 15 minutes from the last failure and needs five within 15 minutes", () => {
  const start = Date.UTC(2027, 0, 1, 12);
  const at = (minutes: number) => new Date(start + minutes * 60_000);
  const failures = [4, 3, 2, 1, 0].map(at);
  assert.equal(lockedMinutes(failures, at(4)), 15);
  assert.equal(lockedMinutes(failures, at(18.5)), 1);
  assert.equal(lockedMinutes(failures, at(19)), 0);
  assert.equal(lockedMinutes([20, 15, 10, 5, 0].map(at), at(20)), 0);
  assert.equal(lockedMinutes(failures.slice(1), at(4)), 0);
});

test("a reset link works once, signs out other browsers and lifts the lock", async () => {
  const user = await person();
  const old = new Browser();
  await old.post("/sign-in/email", { email: user.email, password: PASSWORD });
  for (let attempt = 0; attempt < 5; attempt += 1)
    await new Browser().post("/sign-in/email", { email: user.email, password: "wrong password" });

  const known = await new Browser().post("/request-password-reset", { email: user.email, redirectTo: "/reset-password" });
  const unknown = await new Browser().post("/request-password-reset", {
    email: "nobody@example.com",
    redirectTo: "/reset-password",
  });
  assert.deepEqual(known, unknown);
  const token = new URL(linkIn(await lastMailTo(user.email))).pathname.split("/").pop()!;
  assert.equal((await new Browser().post("/reset-password", { token, newPassword: "password123" })).status, 400);
  assert.equal((await new Browser().post("/reset-password", { token, newPassword: "a much better one" })).status, 200);
  assert.equal((await new Browser().post("/reset-password", { token, newPassword: "another good one" })).status, 400);
  assert.equal(await old.session(), null);
  assert.equal((await new Browser().post("/sign-in/email", { email: user.email, password: "a much better one" })).status, 200);
});

test("two steps with a code by email", async () => {
  const user = await person();
  const browser = new Browser();
  await browser.post("/sign-in/email", { email: user.email, password: PASSWORD });
  assert.equal((await browser.post("/two-factor/enable", { password: PASSWORD, method: "otp" })).status, 200);

  const next = new Browser();
  const first = await next.post("/sign-in/email", { email: user.email, password: PASSWORD });
  assert.equal(first.data?.twoFactorRedirect, true);
  assert.equal(await next.session(), null);
  await next.post("/two-factor/send-otp", {});
  const code = /\b\d{6}\b/.exec((await lastMailTo(user.email)).subject)![0];
  const wrong = code === "000000" ? "000001" : "000000";
  assert.equal((await next.post("/two-factor/verify-otp", { code: wrong })).status, 401);
  assert.equal((await next.post("/two-factor/verify-otp", { code })).status, 200);
  assert.equal((await next.session())?.user.id, user.id);
});

test("two steps with an authenticator app and a recovery code", async () => {
  const user = await person();
  const browser = new Browser();
  await browser.post("/sign-in/email", { email: user.email, password: PASSWORD });
  const enabled = await browser.post("/two-factor/enable", { password: PASSWORD, method: "totp" });
  const uri = String(enabled.data?.totpURI);
  const recovery = enabled.data?.backupCodes as string[];
  assert.equal(recovery.length, 10);
  // Not active before the first right code, so a failed set-up locks nobody out.
  assert.equal(
    (await new Browser().post("/sign-in/email", { email: user.email, password: PASSWORD })).data?.twoFactorRedirect,
    undefined,
  );
  assert.equal((await browser.post("/two-factor/verify-totp", { code: appCode(uri) })).status, 200);

  const withApp = new Browser();
  assert.equal((await withApp.post("/sign-in/email", { email: user.email, password: PASSWORD })).data?.twoFactorRedirect, true);
  const byMail = await withApp.post("/two-factor/send-otp", {});
  assert.equal(byMail.data?.code, "USE_AUTHENTICATOR");
  assert.equal((await mailsTo(user.email)).length, 0);
  assert.equal((await withApp.post("/two-factor/verify-totp", { code: appCode(uri) })).status, 200);

  const withRecovery = new Browser();
  await withRecovery.post("/sign-in/email", { email: user.email, password: PASSWORD });
  assert.equal((await withRecovery.post("/two-factor/verify-backup-code", { code: recovery[0] })).status, 200);
  const again = new Browser();
  await again.post("/sign-in/email", { email: user.email, password: PASSWORD });
  assert.equal((await again.post("/two-factor/verify-backup-code", { code: recovery[0] })).status, 401);
});

test("wrong second codes lock the email too", async () => {
  const user = await person();
  const browser = new Browser();
  await browser.post("/sign-in/email", { email: user.email, password: PASSWORD });
  await browser.post("/two-factor/enable", { password: PASSWORD, method: "otp" });
  const attacker = new Browser();
  await attacker.post("/sign-in/email", { email: user.email, password: PASSWORD });
  await attacker.post("/two-factor/send-otp", {});
  const code = /\b\d{6}\b/.exec((await lastMailTo(user.email)).subject)![0];
  for (let attempt = 0; attempt < 5; attempt += 1)
    await attacker.post("/two-factor/verify-otp", { code: code === "111111" ? "111112" : "111111" });
  assert.equal((await attacker.post("/two-factor/verify-otp", { code })).status, 429);
  assert.equal((await new Browser().post("/sign-in/email", { email: user.email, password: PASSWORD })).status, 429);
});
