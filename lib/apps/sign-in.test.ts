import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { agree, listApps, readAgreement, registerApp, removeApp } from "@/lib/apps/agree";
import { endAllConnections, endConnection, listConnections, saveAppAccess } from "@/lib/apps/connections";
import { resourceMetadata } from "@/lib/apps/discovery";
import { clientDocuments, issuerAddress, mcpAddress } from "@/lib/apps/provider";
import { signedQuery, startAgain } from "@/lib/apps/request";
import { handleAuth } from "@/lib/auth/handle";
import { auth } from "@/lib/auth/server";
import { readHistory } from "@/lib/history/read";
import { settings } from "@/lib/settings/env";
import { closeDb, systemDb } from "@/lib/db";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { type Ask, askAddress, codeIn, fetchTokens, proofPair, sendPerson } from "@/tests/support/app-sign-in";
import { appClient, askApps, tell } from "@/tests/support/apps";
import { Browser } from "@/tests/support/browser";
import { contextOf, makePerson, makeRole, makeWorkspace, PASSWORD, removeWorkspaces } from "@/tests/support/people";

const RETURN = "https://desk-helper.example/back";
let workspace = "";
let other = "";
let boss: CrmContext;
let dan: CrmContext;
let bossBrowser: Browser;
let danBrowser: Browser;
let clientId = "";
const cookies = (browser: Browser) => new Headers({ cookie: browser.cookieHeader() });

async function signedIn(userId: string): Promise<Browser> {
  const user = await systemDb().user.findUniqueOrThrow({ where: { id: userId } });
  const browser = new Browser();
  assert.equal((await browser.post("/sign-in/email", { email: user.email, password: PASSWORD })).status, 200);
  return browser;
}

before(async () => {
  workspace = await makeWorkspace("Apps that sign in");
  other = await makeWorkspace("Another agency");
  const agent = await makeRole(workspace, "Agent");
  const [bossId, danId] = [
    await makePerson(workspace, "ADMIN", { name: "Ada Boss", password: true }),
    await makePerson(workspace, "REGULAR", { name: "Dan Agent", password: true, roleIds: [agent] }),
  ];
  [boss, dan] = [await contextOf(bossId, workspace), await contextOf(danId, workspace)];
  [bossBrowser, danBrowser] = [await signedIn(bossId), await signedIn(danId)];
  await saveAppAccess(boss, { allowed: true, roleIds: [] });
  ({ clientId } = await registerApp(boss, { name: "Desk helper", returnAddresses: [RETURN] }, cookies(bossBrowser)));
});
after(async () => {
  await systemDb().oauthClient.deleteMany({
    where: { OR: [{ referenceId: { in: [workspace, other] } }, { clientId: { startsWith: "https://assistant.example/" } }] },
  });
  await removeWorkspaces(workspace, other);
  await closeRateLimit();
  await closeDb();
});

test("a person agrees in the browser, and the app then calls with their rights", async () => {
  const proof = proofPair();
  const sent = await sendPerson(danBrowser, { clientId, returnAddress: RETURN, challenge: proof.challenge });
  assert.equal(sent.status, 302, JSON.stringify(sent));
  assert.equal(sent.to?.pathname, "/connect-app", String(sent.to));

  const view = await readAgreement(dan, sent.query);
  assert.equal(view.state, "ready", JSON.stringify(view));
  if (view.state !== "ready") return;
  assert.deepEqual(view.app, { name: "Desk helper", publishedAt: null, returnsTo: "desk-helper.example" });
  assert.equal(view.asksChange, true);

  const { url } = await agree(dan, { query: sent.query, accept: true }, cookies(danBrowser));
  assert.ok(url.startsWith(`${RETURN}?`), url);
  assert.equal(new URL(url).searchParams.get("state"), "s-1");

  const form = { grant_type: "authorization_code", code: codeIn(url), redirect_uri: RETURN, client_id: clientId };
  const tokens = await fetchTokens({ ...form, code_verifier: proof.verifier, resource: mcpAddress() });
  assert.equal(tokens.status, 200, JSON.stringify(tokens.data));
  assert.equal(tokens.data.token_type, "Bearer");
  assert.equal(tokens.data.scope, "crm.read offline_access", "changing was not ticked, so it is not in the token");
  assert.ok(tokens.refresh, "the app can stay connected");

  const [connection] = await listConnections(dan);
  assert.deepEqual(
    { name: connection.name, kind: connection.kind, mayChange: connection.mayChange, expiresAt: connection.expiresAt },
    { name: "Desk helper", kind: "app", mayChange: false, expiresAt: null },
  );

  const client = await appClient(tokens.access, "Desk helper");
  const about = await tell(client, "about_workspace");
  assert.deepEqual(about.data.person, { id: dan.user.id, name: "Dan Agent" });
  assert.equal(about.data.acts_through, "Desk helper");
  const note = await tell(client, "add_task", { name: "Call the owner" });
  assert.equal(note.ok, false);
  assert.match(note.text, /may only read/);
  await client.close();
  assert.equal((await askApps({ key: tokens.access, body: "{}" })).status === 401, false);
});

type Connected = { access: string; refresh: string; scope: string };

/** Sends the person to the start and gives the code they come back with. They agree when they are asked to. */
async function codeFor(browser: Browser, person: CrmContext, ask: Ask, mayChange?: boolean): Promise<string> {
  const sent = await sendPerson(browser, ask);
  if (sent.to?.pathname !== "/connect-app") return codeIn(String(sent.to));
  return codeIn((await agree(person, { query: sent.query, accept: true, mayChange }, cookies(browser))).url);
}

/** The whole way of an app: the person is sent here, agrees, and the app fetches its tokens. */
async function connectApp(
  browser: Browser,
  person: CrmContext,
  options: { mayChange?: boolean; client?: string } = {},
): Promise<Connected> {
  const proof = proofPair();
  const id = options.client ?? clientId;
  const code = await codeFor(
    browser,
    person,
    { clientId: id, returnAddress: RETURN, challenge: proof.challenge },
    options.mayChange,
  );
  const form = { grant_type: "authorization_code", code, redirect_uri: RETURN, client_id: id };
  const tokens = await fetchTokens({ ...form, code_verifier: proof.verifier, resource: mcpAddress() });
  assert.equal(tokens.status, 200, JSON.stringify(tokens.data));
  return { access: tokens.access, refresh: tokens.refresh, scope: String(tokens.data.scope) };
}

const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
const statusWith = async (token: string) => (await askApps({ key: token, body: rpc })).status;

/** A token as another server would sign it: the right names in it, but not our key. */
function foreignToken(claims: Record<string, unknown>): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = `${part({ alg: "RS256", typ: "at+jwt", kid: "elsewhere" })}.${part(claims)}`;
  return `${head}.${sign("sha256", Buffer.from(head), privateKey).toString("base64url")}`;
}

test("a token of another server is refused, also one of ours that is for another address", async () => {
  const mine = await connectApp(danBrowser, dan);
  assert.equal(await statusWith(mine.access), 200);
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    ...{ iss: issuerAddress(), aud: mcpAddress(), sub: dan.user.id, azp: clientId, workspace_id: workspace },
    ...{ scope: "crm.read", iat: now, exp: now + 600 },
  };
  const refused = await askApps({ key: foreignToken(claims), body: rpc });
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get("www-authenticate") ?? "", /invalid_token.*resource_metadata=/);
  // Signed with our own key, but issued for another address.
  const elsewhere = await auth().api.signJWT({ body: { payload: { ...claims, aud: "https://other.example/mcp" } } });
  assert.equal(await statusWith(elsewhere.token), 401);
  // The token of the library for a browser session is not a token for apps, and its address is closed.
  const session = await danBrowser.open("/token");
  assert.equal(session.status, 404);
  // Issued by us without naming the address for AI apps: not accepted there.
  const proof = proofPair();
  const code = await codeFor(danBrowser, dan, { clientId, returnAddress: RETURN, challenge: proof.challenge, resource: null });
  const form = { grant_type: "authorization_code", code, redirect_uri: RETURN, client_id: clientId };
  const plain = await fetchTokens({ ...form, code_verifier: proof.verifier });
  assert.equal(plain.status, 200, JSON.stringify(plain.data));
  assert.equal(await statusWith(plain.access), 401);
  // A person's part of a token changed by hand breaks the signature.
  const [head, body, signature] = mine.access.split(".");
  const changed = JSON.parse(Buffer.from(body, "base64url").toString()) as Record<string, unknown>;
  const forged = `${head}.${Buffer.from(JSON.stringify({ ...changed, sub: boss.user.id })).toString("base64url")}.${signature}`;
  assert.equal(await statusWith(forged), 401);
});

test("a changed return address is refused, at the start and when the code is exchanged", async () => {
  const proof = proofPair();
  const before = await systemDb().verification.count();
  const sent = await sendPerson(danBrowser, { clientId, returnAddress: "https://evil.example/back", challenge: proof.challenge });
  // The person stays here and reads that the request is not right. They are not sent to the address it named.
  assert.equal(String(sent.to), `${settings().APP_URL}/connect-app?problem=request`);
  // An address that only starts like the registered one is another address.
  const longer = await sendPerson(danBrowser, { clientId, returnAddress: `${RETURN}/../elsewhere`, challenge: proof.challenge });
  assert.equal(longer.to?.pathname, "/connect-app");
  assert.equal(longer.to?.searchParams.get("sig"), null);
  assert.equal(await systemDb().verification.count(), before, "no code was made");

  const code = await codeFor(danBrowser, dan, { clientId, returnAddress: RETURN, challenge: proof.challenge });
  assert.ok(code);
  const form = {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    code_verifier: proof.verifier,
    resource: mcpAddress(),
  };
  const swapped = await fetchTokens({ ...form, redirect_uri: "https://evil.example/back" });
  assert.equal(swapped.status >= 400, true, JSON.stringify(swapped.data));
  assert.equal(swapped.access, "");
});

test("a code works once, and not without the secret the app kept", async () => {
  const proof = proofPair();
  const ask = { clientId, returnAddress: RETURN, challenge: proof.challenge };
  const form = {
    grant_type: "authorization_code",
    code: await codeFor(danBrowser, dan, ask),
    redirect_uri: RETURN,
    client_id: clientId,
    resource: mcpAddress(),
  };
  const guessed = await fetchTokens({ ...form, code_verifier: proofPair().verifier });
  assert.equal(guessed.status >= 400, true, JSON.stringify(guessed.data));
  assert.equal(guessed.access, "");

  const next = proofPair();
  const once = {
    ...form,
    code: await codeFor(danBrowser, dan, { ...ask, challenge: next.challenge }),
    code_verifier: next.verifier,
  };
  const first = await fetchTokens(once);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const second = await fetchTokens(once);
  assert.equal(second.status, 400, JSON.stringify(second.data));
  assert.equal(second.data.error, "invalid_grant");
  assert.equal(second.access, "");
});

test("ending a connection stops the app at once, and it must ask the person again", async () => {
  const mine = await connectApp(danBrowser, dan);
  assert.equal(await statusWith(mine.access), 200);
  const [open] = (await listConnections(dan)).filter((row) => row.state === "open");
  await endConnection(dan, open.id);
  const refused = await askApps({ key: mine.access, body: rpc });
  assert.equal(refused.status, 401);
  assert.match(await refused.text(), /This connection was ended/);
  const renewed = await fetchTokens({
    grant_type: "refresh_token",
    refresh_token: mine.refresh,
    client_id: clientId,
    resource: mcpAddress(),
  });
  assert.equal(renewed.status >= 400, true, JSON.stringify(renewed.data));
  const sent = await sendPerson(danBrowser, { clientId, returnAddress: RETURN, challenge: proofPair().challenge });
  assert.equal(sent.to?.pathname, "/connect-app", "the agreement is asked again");

  // An admin ends all at once.
  const back = await connectApp(danBrowser, dan);
  assert.equal(await statusWith(back.access), 200);
  assert.equal(await endAllConnections(boss), 1);
  assert.equal(await statusWith(back.access), 401);
  assert.equal(await systemDb().oauthConsent.count({ where: { referenceId: workspace } }), 0);
  assert.equal(await systemDb().oauthRefreshToken.count({ where: { referenceId: workspace } }), 0);
});

test("the app stays connected after the person signs out, and changes need the person's tick", async () => {
  const browser = await signedIn(dan.user.id);
  const mine = await connectApp(browser, dan, { mayChange: true });
  assert.equal(mine.scope, "crm.read crm.write offline_access");
  const session = await browser.session();
  await systemDb().session.deleteMany({ where: { id: session!.session.id } });
  const renewed = await fetchTokens({
    grant_type: "refresh_token",
    refresh_token: mine.refresh,
    client_id: clientId,
    resource: mcpAddress(),
  });
  assert.equal(renewed.status, 200, JSON.stringify(renewed.data));
  const client = await appClient(renewed.access, "Desk helper");
  const task = await tell(client, "add_task", { name: "Call the owner of 3 Mill Lane" });
  assert.equal(task.ok, true, task.text);
  await client.close();
  const { entries } = await readHistory(boss.db, boss.access, { recordType: "task", recordId: String(task.data.task_id) });
  assert.equal(entries[0]?.by, "Dan Agent through Desk helper");
  const made = (await readHistory(boss.db, boss.access, { recordType: "appConnection" })).entries;
  assert.ok(
    made.some((entry) => entry.action === "created" && entry.by === "Dan Agent"),
    JSON.stringify(made.slice(0, 2)),
  );
  await endAllConnections(boss);
});

test("the workspace decides who may agree", async () => {
  const ask = async (browser: Browser, person: CrmContext, client = clientId) => {
    const sent = await sendPerson(browser, { clientId: client, returnAddress: RETURN, challenge: proofPair().challenge });
    return { sent, view: await readAgreement(person, sent.query) };
  };
  await endAllConnections(boss);
  const role = await makeRole(workspace, "Listers");
  await saveAppAccess(boss, { allowed: true, roleIds: [role] });
  const { sent, view } = await ask(danBrowser, dan);
  assert.equal(view.state, "role");
  await assert.rejects(agree(dan, { query: sent.query, accept: true }, cookies(danBrowser)), /You may not connect an AI app/);
  assert.equal((await listConnections(dan)).filter((row) => row.state === "open").length, 0);
  // Saying no is always possible, and sends the person back to the app with the refusal.
  const no = await agree(dan, { query: sent.query, accept: false }, cookies(danBrowser));
  assert.match(no.url, /^https:\/\/desk-helper\.example\/back\?error=access_denied/);

  await saveAppAccess(boss, { allowed: false, roleIds: [] });
  assert.equal((await ask(danBrowser, dan)).view.state, "off");
  await saveAppAccess(boss, { allowed: true, roleIds: [] });
  assert.equal((await readAgreement(dan, `${sent.query}0`)).state, "invalid", "a changed request is no request");
  assert.equal(
    (await readAgreement({ ...dan, acting: { adminName: "Ada Boss", until: new Date(Date.now() + 60_000) } }, sent.query)).state,
    "acting",
  );

  // An app registered by another agency is not offered here.
  const eveId = await makePerson(other, "ADMIN", { name: "Eve Elsewhere", password: true });
  const [eve, eveBrowser] = [await contextOf(eveId, other), await signedIn(eveId)];
  await saveAppAccess(eve, { allowed: true, roleIds: [] });
  const theirs = await registerApp(eve, { name: "Their tool", returnAddresses: [RETURN], secret: "post" }, cookies(eveBrowser));
  assert.ok(theirs.clientSecret && theirs.clientSecret.length > 20);
  assert.equal((await ask(danBrowser, dan, theirs.clientId)).view.state, "other_workspace");
  assert.deepEqual(
    (await listApps(eve)).map((app) => [app.name, app.secret, app.connections]),
    [["Their tool", "post", 0]],
  );
  assert.deepEqual(
    (await listApps(boss)).map((app) => app.name),
    ["Desk helper"],
  );
  // With a secret, the app must show it when it fetches tokens.
  const proof = proofPair();
  const theirSent = await sendPerson(eveBrowser, {
    clientId: theirs.clientId,
    returnAddress: RETURN,
    challenge: proof.challenge,
  });
  const { url } = await agree(eve, { query: theirSent.query, accept: true }, cookies(eveBrowser));
  const form = {
    grant_type: "authorization_code",
    code: codeIn(url),
    redirect_uri: RETURN,
    client_id: theirs.clientId,
    code_verifier: proof.verifier,
    resource: mcpAddress(),
  };
  assert.equal((await fetchTokens({ ...form, client_secret: "not the secret" })).status >= 400, true);
  const next = proofPair();
  const second = await codeFor(eveBrowser, eve, { clientId: theirs.clientId, returnAddress: RETURN, challenge: next.challenge });
  const withSecret = await fetchTokens({
    ...form,
    code: second,
    code_verifier: next.verifier,
    client_secret: theirs.clientSecret,
  });
  assert.equal(withSecret.status, 200, JSON.stringify(withSecret.data));
  assert.equal(await statusWith(withSecret.access), 200);
  // Removing the app ends its connections and what was agreed.
  await assert.rejects(removeApp(boss, theirs.clientId), /not found/i);
  await removeApp(eve, theirs.clientId);
  assert.equal(await statusWith(withSecret.access), 401);
  assert.deepEqual(await listApps(eve), []);
  // Only admins register apps, and a return address must be safe.
  await assert.rejects(registerApp(dan, { name: "Mine", returnAddresses: [RETURN] }, cookies(danBrowser)));
  for (const bad of ["http://desk-helper.example/back", "javascript:alert(1)", "https://a.example/back#part", "not an address"])
    await assert.rejects(registerApp(boss, { name: "Bad", returnAddresses: [bad] }, cookies(bossBrowser)), Error, bad);
});

test("only the protocol's own addresses are open, and the documents say how to sign in", async () => {
  const call = (path: string, method = "POST") =>
    handleAuth(
      new Request(`${settings().APP_URL}/api/auth${path}`, {
        method,
        headers: { cookie: bossBrowser.cookieHeader(), origin: settings().APP_URL, "content-type": "application/json" },
        body: method === "POST" ? "{}" : undefined,
      }),
    );
  for (const path of [
    "/oauth2/consent",
    "/oauth2/continue",
    "/oauth2/register",
    "/oauth2/create-client",
    "/admin/oauth2/create-client",
    "/oauth2/introspect",
  ])
    assert.equal((await call(path)).status, 404, path);
  for (const path of ["/token", "/oauth2/get-clients", "/oauth2/get-consents", "/oauth2/userinfo"])
    assert.equal((await call(path, "GET")).status, 404, path);
  assert.equal((await call("/oauth2/token", "GET")).status, 405);
  // The same addresses called at the library itself, past our list, are closed as well.
  const direct = await auth().handler(
    new Request(`${settings().APP_URL}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { cookie: danBrowser.cookieHeader(), origin: settings().APP_URL, "content-type": "application/json" },
      body: JSON.stringify({ accept: true }),
    }),
  );
  assert.equal(direct.status, 404);

  const resource = (await resourceMetadata().json()) as Record<string, unknown>;
  assert.deepEqual(resource.authorization_servers, [issuerAddress()]);
  assert.equal(resource.resource, mcpAddress());
  const answer = await auth().handler(new Request(`${issuerAddress()}/.well-known/oauth-authorization-server`));
  assert.equal(answer.status, 200);
  const server = (await answer.json()) as Record<string, unknown>;
  assert.equal(server.issuer, issuerAddress());
  assert.equal(server.authorization_endpoint, `${settings().APP_URL}/api/auth/oauth2/authorize`);
  assert.equal(server.token_endpoint, `${settings().APP_URL}/api/auth/oauth2/token`);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  assert.equal(server.client_id_metadata_document_supported, true);
  assert.equal(server.registration_endpoint, undefined, "apps do not register themselves");
  assert.deepEqual(server.grant_types_supported, ["authorization_code", "refresh_token"]);
  const keys = await handleAuth(new Request(`${settings().APP_URL}/api/auth/jwks`));
  assert.equal(keys.status, 200);
  assert.ok(
    ((await keys.json()) as { keys: { d?: string }[] }).keys.every((key) => key.d === undefined),
    "public parts only",
  );
});

test("an app that publishes a document about itself needs no registration", async () => {
  const id = "https://assistant.example/oauth/client.json";
  const document = {
    ...{ client_id: id, client_name: "Example assistant", client_uri: "https://assistant.example" },
    ...{ redirect_uris: [RETURN], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
    token_endpoint_auth_method: "none",
  };
  const asked: string[] = [];
  const real = clientDocuments.fetch;
  clientDocuments.fetch = async (input) => {
    const address = String(input instanceof Request ? input.url : input);
    asked.push(address);
    if (address === id) return Response.json(document, { headers: { "cache-control": "max-age=300" } });
    // A document that names another app than the address it lies at.
    if (address.endsWith("/liar.json")) return Response.json({ ...document, client_id: id });
    return new Response("not found", { status: 404 });
  };
  try {
    const proof = proofPair();
    const sent = await sendPerson(danBrowser, { clientId: id, returnAddress: RETURN, challenge: proof.challenge });
    assert.equal(sent.to?.pathname, "/connect-app", String(sent.to));
    assert.deepEqual(asked, [id]);
    const view = await readAgreement(dan, sent.query);
    assert.equal(view.state, "ready", JSON.stringify(view));
    if (view.state !== "ready") return;
    assert.deepEqual(view.app, { name: "Example assistant", publishedAt: "assistant.example", returnsTo: "desk-helper.example" });
    const mine = await connectApp(danBrowser, dan, { client: id });
    assert.equal(await statusWith(mine.access), 200);
    assert.equal((await listConnections(dan)).filter((row) => row.state === "open")[0].name, "Example assistant");

    for (const wrong of ["https://assistant.example/liar.json", "https://assistant.example/missing.json"]) {
      const refused = await sendPerson(danBrowser, { clientId: wrong, returnAddress: RETURN, challenge: proof.challenge });
      assert.equal(String(refused.to), `${settings().APP_URL}/connect-app?problem=request`, wrong);
    }
    // A return address the document does not name is refused for this app too.
    const elsewhere = await sendPerson(danBrowser, {
      clientId: id,
      returnAddress: "https://evil.example/back",
      challenge: proof.challenge,
    });
    assert.equal(String(elsewhere.to), `${settings().APP_URL}/connect-app?problem=request`);
  } finally {
    clientDocuments.fetch = real;
  }
});

/** The address of a page as the page itself reads it. */
const searchOf = (address: URL): Record<string, string | string[]> => {
  const search: Record<string, string | string[]> = {};
  for (const name of new Set(address.searchParams.keys())) {
    const values = address.searchParams.getAll(name);
    search[name] = values.length === 1 ? values[0] : values;
  }
  return search;
};
const sorted = (query: string) => [...new URLSearchParams(query)].map((pair) => pair.join("=")).sort();

test("a person who must sign in first comes back to the same request, and nothing can be added to it", async () => {
  const ask = { clientId, returnAddress: RETURN, challenge: proofPair().challenge, state: "kept" };
  const stranger = await sendPerson(new Browser(), ask);
  assert.equal(stranger.to?.pathname, "/sign-in", String(stranger.to));
  const search = searchOf(stranger.to!);
  const query = signedQuery(search);
  assert.ok(query);
  // After sign-in the browser goes to the start again, with what the app asked and nothing else.
  const again = startAgain(query);
  assert.ok(again.startsWith("/api/auth/oauth2/authorize?"));
  assert.deepEqual(sorted(again.split("?")[1]), sorted(askAddress(ask).split("?")[1]));
  const browser = await signedIn(dan.user.id);
  const { location } = await browser.open(again.replace("/api/auth", ""));
  const page = new URL(location ?? "", settings().APP_URL);
  assert.equal(page.pathname, "/connect-app");
  const asked = signedQuery(searchOf(page));
  assert.ok(asked);
  assert.equal((await readAgreement(dan, asked)).state, "ready");

  // What is added to the address of the page later is not passed on, and a changed part breaks the request.
  page.searchParams.append("resource", "https://other.example/mcp");
  assert.equal((await readAgreement(dan, signedQuery(searchOf(page))!)).state, "invalid");
  assert.equal(
    new URLSearchParams(signedQuery({ ...searchOf(new URL(location ?? "", settings().APP_URL)), extra: "1" })!).has("extra"),
    false,
  );
  assert.equal(signedQuery({}), null);
  assert.equal(signedQuery({ sig: "x", client_id: clientId }), null);
  // A wish for a new sign-in is not asked twice, or the person would never arrive.
  assert.equal(
    startAgain("client_id=a&prompt=login&sig=x&exp=1&ba_iat=2&ba_param=client_id"),
    "/api/auth/oauth2/authorize?client_id=a",
  );
  assert.equal(startAgain("client_id=a&prompt=login+consent"), "/api/auth/oauth2/authorize?client_id=a&prompt=consent");
});
