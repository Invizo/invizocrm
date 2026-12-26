import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { companyInput, saveCompanySignIn, withSecret, type CompanyInput } from "@/lib/auth/company/config";
import { testDirectory } from "@/lib/auth/company/ldap";
import { closeDb, systemDb } from "@/lib/db";
import { Browser } from "@/tests/support/browser";
import { Directory, makeCertificate } from "@/tests/support/directory";
import { lastMailTo } from "@/tests/support/mail";
import {
  contextOf,
  join,
  makePerson,
  makeTeam,
  makeWorkspace,
  removeWorkspaces,
  sessionOf,
  stamp,
  visit,
} from "@/tests/support/people";

const identity = makeCertificate();
const READER = { dn: "cn=reader,dc=lopez", password: "reader secret", attributes: {} };
const person = (uid: string, groups: string[] = []) => ({
  dn: `uid=${uid},ou=people,dc=lopez`,
  password: `${uid} password`,
  attributes: { uid: [uid], mail: [`${uid}@example.com`], cn: [`${uid} Lopez`], memberOf: groups, status: ["active"] },
});
const uid = `mia-${stamp()}`;
const both = `leo-${stamp()}`;
const directory = new Directory(
  [
    READER,
    person(uid, ["cn=sales,ou=groups,dc=lopez"]),
    person(both),
    { ...person("gone"), attributes: { uid: ["gone"], status: ["left"] } },
  ],
  identity,
);

let workspaceId = "";
let other = "";
let sales = "";
let secure = "";
let plain = "";
let admin: Awaited<ReturnType<typeof contextOf>>;
const input = (config: Record<string, unknown> = {}, extra: Partial<CompanyInput> = {}): CompanyInput =>
  companyInput.parse({
    method: "LDAP",
    enabled: true,
    label: "Lopez directory",
    config: {
      url: secure,
      certificate: identity.cert,
      bindDn: READER.dn,
      baseDn: "dc=lopez",
      filter: "(status=active)",
      userAttribute: "uid",
      ...config,
    },
    secret: READER.password,
    createPeople: true,
    roleIds: [],
    teamMap: { sales },
    adminsOnlyPassword: false,
    ...extra,
  });
before(async () => {
  [secure, plain] = await Promise.all([directory.listen("ldaps"), directory.listen("starttls")]);
  [workspaceId, other] = [await makeWorkspace("Lopez Homes"), await makeWorkspace("Other")];
  admin = await contextOf(await makePerson(workspaceId, "ADMIN"), workspaceId);
  sales = await makeTeam(workspaceId, "Sales");
  await saveCompanySignIn(admin, input());
});
after(async () => {
  await removeWorkspaces(workspaceId, other);
  await Promise.all([directory.close(), closeDb()]);
});
const signIn = async (username: string, password: string, browser = new Browser()) => ({
  browser,
  ...(await browser.post("/sign-in/username", { workspaceId, username, password })),
});

test("a directory password opens this workspace, with name, team and a session limited to it", async () => {
  for (const url of [secure, plain]) {
    await saveCompanySignIn(admin, input({ url }));
    const { browser, status } = await signIn(uid.toUpperCase(), `${uid} password`);
    assert.equal(status, 200, url);
    const seen = await visit(browser);
    assert.ok(seen.state === "ok");
    assert.deepEqual([seen.context.user.name, seen.context.access.teamIds], [`${uid} Lopez`, [sales]]);
    const session = (await sessionOf(browser))!;
    assert.deepEqual([session.method, session.onlyWorkspaceId], ["LDAP", workspaceId]);
  }
  await saveCompanySignIn(admin, input());
});

test("wrong, empty and crafted entries are refused alike, and five failures lock the name", async () => {
  const answers = [];
  for (const [name, password] of [
    [uid, "wrong"],
    [uid, ""],
    ["nobody", "x"],
    ["*", `${uid} password`],
    [`${uid})(uid=*`, `${uid} password`],
    ["gone", "gone password"],
  ])
    answers.push(await signIn(name, password));
  assert.deepEqual(new Set(answers.map((answer) => JSON.stringify([answer.status, answer.data]))).size, 1);
  assert.equal(answers[0].status, 401);
  const { id } = await systemDb().user.findUniqueOrThrow({ where: { email: `${uid}@example.com` } });
  assert.equal(await systemDb().signInEntry.count({ where: { userId: id, method: "LDAP", outcome: "wrong_password" } }), 1);
  for (let attempt = 0; attempt < 3; attempt += 1) await signIn(uid, "wrong");
  assert.equal((await signIn(uid, `${uid} password`)).status, 429);
});

test("a wrong certificate stops everything before a name or password is sent", async () => {
  const stranger = makeCertificate();
  const elsewhere = makeCertificate("directory.example.com");
  const before = directory.binds.length;
  for (const url of [secure, plain])
    for (const certificate of [stranger.cert, ""]) {
      await assert.rejects(
        testDirectory(await withSecret(workspaceId, input({ url, certificate }))),
        { code: "directory_certificate" },
        `${url} ${certificate.length}`,
      );
    }
  // Trusted, but issued for another name.
  const misnamed = new Directory([READER], elsewhere);
  const url = await misnamed.listen("ldaps");
  await assert.rejects(testDirectory(await withSecret(workspaceId, input({ url, certificate: elsewhere.cert }))), {
    code: "directory_certificate",
  });
  assert.deepEqual([directory.binds.length, misnamed.binds.length], [before, 0]);
  await misnamed.close();
});

test("the test names what is wrong, and a directory that is down leaves the password sign-in open", async () => {
  await testDirectory(await withSecret(workspaceId, input()));
  await assert.rejects(testDirectory(await withSecret(workspaceId, input({}, { secret: "wrong" }))), {
    code: "directory_account",
  });
  await assert.rejects(testDirectory(await withSecret(workspaceId, input({ filter: "(status=nobody)" }))), {
    code: "directory_search",
  });
  await saveCompanySignIn(admin, input({ url: "ldaps://localhost:1" }));
  const down = await signIn(both, `${both} password`);
  assert.deepEqual([down.status, down.data?.code], [503, "directory_unreachable"]);
  await saveCompanySignIn(admin, input());
});

test("the second step is asked for, and its code opens only this workspace", async () => {
  await signIn(both, `${both} password`);
  const user = await systemDb().user.findUniqueOrThrow({ where: { email: `${both}@example.com` } });
  await join(other, user.id, "ADMIN");
  await systemDb().user.update({ where: { id: user.id }, data: { twoFactorEnabled: true } });
  const { browser, data } = await signIn(both, `${both} password`);
  assert.equal(data?.twoFactorRedirect, true);
  assert.equal(await browser.session(), null);
  await browser.post("/two-factor/send-otp", {});
  const code = /\b\d{6}\b/.exec((await lastMailTo(user.email)).subject)![0];
  assert.equal((await browser.post("/two-factor/verify-otp", { code })).status, 200);
  const session = (await sessionOf(browser))!;
  assert.deepEqual([session.method, session.onlyWorkspaceId], ["LDAP", workspaceId]);
  await systemDb().session.update({ where: { id: session.id }, data: { workspaceId: other } });
  const seen = await visit(browser);
  assert.equal(seen.state === "ok" && seen.context.workspaceId, workspaceId);
});

test("turning on the second step keeps the session limited to this workspace", async () => {
  const { browser } = await signIn(both, "wrong");
  assert.equal(await browser.session(), null);
  const user = await systemDb().user.findUniqueOrThrow({ where: { email: `${both}@example.com` } });
  await systemDb().user.update({ where: { id: user.id }, data: { twoFactorEnabled: false } });
  await signIn(both, `${both} password`, browser);
  // This person has no password in InvizoCRM, so none is asked for.
  assert.equal((await browser.post("/two-factor/enable", { method: "otp" })).status, 200);
  const session = (await sessionOf(browser))!;
  assert.deepEqual([session.method, session.onlyWorkspaceId], ["LDAP", workspaceId]);
});
