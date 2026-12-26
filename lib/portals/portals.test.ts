import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { comparePortal } from "@/lib/portals/compare";
import { actOnPortal, addPortal, changePortal, listPortals } from "@/lib/portals/connections";
import { portalsOfHome, setHomeOnPortal } from "@/lib/portals/home";
import { syncPortal } from "@/lib/portals/sync";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { makeHome } from "@/tests/support/homes";
import { contextOf, makePerson, makeTeam, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";
import { fakePortals, type FakePortals } from "@/tests/support/portals";

let portals: FakePortals;
const made: string[] = [];

before(async () => {
  portals = await fakePortals();
});

after(async () => {
  await removeWorkspaces(...made);
  await portals.close();
  await Promise.all([closeQueue(), closeRateLimit()]);
  await closeDb();
});

const later = (minutes: number) => ({ now: new Date(Date.now() + minutes * 60_000) });

async function agency(country = "US") {
  Object.assign(portals.state, { down: false, signIn: true, refuse: null });
  const ws = await makeWorkspace("Portals", { country });
  made.push(ws);
  const boss = await makePerson(ws, "ADMIN", { name: "Ada Boss" });
  const agent = await makePerson(ws, "REGULAR", { name: "Ben Agent" });
  const team = await makeTeam(ws, "Sales", [agent]);
  const by = await contextOf(boss, ws);
  const db = workspaceDb(ws);
  const full = async (name: string, data: Parameters<typeof makeHome>[2] = {}) => {
    const home = await makeHome(ws, name, {
      ...{ teamIds: [team], assignedToId: agent, postalCode: "90210", description: "A bright flat.", ...data },
    });
    const file = await db.file.create({
      data: {
        ...{ workspaceId: ws, visibility: "PUBLIC", status: "READY", key: `test/${stamp()}`, name: "a.jpg", size: 1 },
        sizes: { large: { key: `test/${stamp()}.webp`, width: 10, height: 10 } },
      },
    });
    await db.propertyPhoto.create({ data: { workspaceId: ws, propertyId: home.id, fileId: file.id, position: 0 } });
    return home;
  };
  const connect = async (teamId = team) => {
    const { id } = await addPortal(by, { adapter: "example-homes", teamId, details: portals.homes, sourced: false });
    return id;
  };
  const told = (kind: string, userId: string) => systemDb().notification.count({ where: { workspaceId: ws, kind, userId } });
  return { ws, boss, agent, team, by, db, full, connect, told };
}

test("nothing goes out before the test listing, then only complete homes without private facts", async () => {
  const { ws, by, db, full, connect } = await agency();
  const owner = await db.contact.create({ data: { workspaceId: ws, name: "Secretowner" } });
  const good = await full("12 Hidden Lane", {
    ownerIds: [owner.id],
    latitude: 38.72345678,
    longitude: -9.1398765,
  });
  const hidden = await full("14 Hidden Lane", { hideAddress: true });
  const poor = await full("Poor home", { postalCode: null, description: null });
  const draft = await full("Draft home", { publishedAt: null, publicSlug: null });
  const id = await connect();
  portals.received.length = 0;
  await syncPortal(ws, id);
  assert.equal(portals.received.length, 0);
  await actOnPortal(by, id, { action: "test" });
  assert.equal([...portals.kept.homes.keys()].filter((ref) => ref.startsWith("test")).length, 0, "the test listing is gone");
  await syncPortal(ws, id);
  assert.ok(portals.kept.homes.has(good.id));
  assert.ok(!portals.kept.homes.has(poor.id) && !portals.kept.homes.has(draft.id));
  const sent = portals.received.join("\n");
  for (const secret of ["Secretowner", "14 Hidden Lane", "38.72345678", "-9.1398765"]) assert.ok(!sent.includes(secret), secret);
  const [state] = await portalsOfHome(by, poor.id);
  assert.equal(state.state, "incomplete");
  assert.deepEqual([...state.missing].sort(), ["description", "postalCode"]);
  assert.deepEqual((await portalsOfHome(by, hidden.id))[0].missing, ["postalCode"], "a hidden address stays here");
  const [live] = await portalsOfHome(by, good.id);
  assert.equal(live.state, "live");
  assert.equal(live.url, `https://homes.example/${good.id}`);
});

test("a price reduction goes out once, and after an outage only the newest price", async () => {
  const { ws, by, db, full, connect } = await agency();
  const home = await full("Price home");
  const id = await connect();
  await actOnPortal(by, id, { action: "test" });
  await syncPortal(ws, id);
  const calls = portals.state.calls;
  await syncPortal(ws, id);
  assert.equal(portals.state.calls, calls, "no change, no call");
  const price = (value: number) => db.property.update({ where: { id: home.id }, data: { price: value } });
  await price(290_000);
  portals.state.down = true;
  await syncPortal(ws, id);
  assert.equal((await portalsOfHome(by, home.id))[0].held, "down");
  await price(280_000);
  portals.state.down = false;
  portals.received.length = 0;
  await syncPortal(ws, id, later(24 * 60));
  assert.equal(portals.received.length, 1);
  assert.equal(Number(portals.kept.homes.get(home.id)?.price), 280_000);
});

test("a refusal is shown with the portal's words and not sent again until something changes", async () => {
  const { ws, by, db, full, connect } = await agency();
  const home = await full("Refused home");
  const id = await connect();
  await actOnPortal(by, id, { action: "test" });
  portals.state.refuse = "Price is not plausible";
  await syncPortal(ws, id);
  const [state] = await portalsOfHome(by, home.id);
  assert.equal(state.state, "refused");
  assert.match(state.message ?? "", /not plausible/);
  portals.state.refuse = null;
  const calls = portals.state.calls;
  await syncPortal(ws, id);
  assert.equal(portals.state.calls, calls);
  await db.property.update({ where: { id: home.id }, data: { price: 310_000 } });
  await syncPortal(ws, id);
  assert.equal((await portalsOfHome(by, home.id))[0].state, "live");
});

test("a lost sign-in stops the sending and tells the administrators once", async () => {
  const { ws, boss, by, full, connect, told } = await agency();
  await full("Waiting home");
  const id = await connect();
  await actOnPortal(by, id, { action: "test" });
  portals.state.signIn = false;
  await syncPortal(ws, id);
  await syncPortal(ws, id, later(24 * 60 - 5));
  assert.equal((await listPortals(by)).connections[0].error, "sign_in");
  assert.equal(await told("connection_failed", boss), 1);
});

test("a sold home that is still public is taken off again and its agent told", async () => {
  const { ws, by, db, agent, full, connect, told } = await agency();
  const home = await full("Sold home");
  const kept = await full("Kept home");
  const id = await connect();
  await actOnPortal(by, id, { action: "test" });
  await syncPortal(ws, id);
  portals.kept.homes.set("someone-elses", { body: {}, price: "1" });
  portals.state.stubborn.add(home.id);
  await db.property.update({ where: { id: home.id }, data: { status: "SOLD" } });
  await syncPortal(ws, id);
  assert.ok(portals.kept.homes.has(home.id));
  portals.state.stubborn.clear();
  await comparePortal(ws, id, later(24 * 60));
  assert.equal(await told("portal_still_public", agent), 1);
  await syncPortal(ws, id, later(24 * 60 + 5));
  assert.ok(!portals.kept.homes.has(home.id));
  assert.ok(portals.kept.homes.has(kept.id));
  assert.ok(portals.kept.homes.has("someone-elses"), "a listing we did not send stays");
  portals.kept.homes.delete("someone-elses");
});

test("one home left out, a deleted home and an ended connection go off the portal", async () => {
  const { ws, by, db, full, connect } = await agency();
  const [a, b, c] = [await full("A home"), await full("B home"), await full("C home")];
  const id = await connect();
  await actOnPortal(by, id, { action: "test" });
  await syncPortal(ws, id);
  await setHomeOnPortal(by, a.id, { portalId: id, off: true });
  await db.property.delete({ where: { id: b.id } });
  await syncPortal(ws, id);
  assert.deepEqual(
    [a, b, c].map((home) => portals.kept.homes.has(home.id)),
    [false, false, true],
  );
  await actOnPortal(by, id, { action: "end" });
  await syncPortal(ws, id);
  assert.ok(!portals.kept.homes.has(c.id));
  assert.equal(await db.listingPortal.count({ where: { id } }), 0);
});

test("a home of two teams goes out once; a team's homes stay out of another team's connection", async () => {
  const { ws, by, team, agent, full, connect } = await agency();
  const second = await makeTeam(ws, "Lettings", [agent]);
  const both = await full("Both teams", { teamIds: [team, second] });
  const other = await full("Second team", { teamIds: [second] });
  const [one, two] = [await connect(), await connect(second)];
  for (const id of [one, two]) await actOnPortal(by, id, { action: "test" });
  portals.received.length = 0;
  for (const id of [one, two]) await syncPortal(ws, id);
  assert.equal(portals.received.filter((body) => body).length, 2);
  assert.ok(portals.kept.homes.has(both.id) && portals.kept.homes.has(other.id));
});

test("only administrators of the workspace see and change a connection, and never read its secret", async () => {
  const [mine, theirs] = [await agency(), await agency()];
  const id = await mine.connect();
  const view = JSON.stringify(await listPortals(mine.by));
  assert.ok(view.includes("branch-7") && !view.includes("key-1"));
  assert.equal((await listPortals(theirs.by)).connections.length, 0);
  await assert.rejects(actOnPortal(theirs.by, id, { action: "test" }));
  const regular = await contextOf(mine.agent, mine.ws);
  await assert.rejects(listPortals(regular));
  await assert.rejects(actOnPortal(regular, id, { action: "end" }));
  const elsewhere = { address: "http://localhost:9/other", branch: "branch-7", key: "" };
  await assert.rejects(
    changePortal(mine.by, id, { details: elsewhere, sourced: false }),
    "the key does not follow a new address",
  );
});

test("the second portal asks for other fields and signs in its own way", async () => {
  const { ws, by, team, full } = await agency("PT");
  const home = await full("Rua Um 1", { latitude: 41.1, longitude: -8.6 });
  const { id } = await addPortal(by, { adapter: "example-places", teamId: team, details: portals.places, sourced: false });
  await actOnPortal(by, id, { action: "test" });
  await syncPortal(ws, id);
  assert.deepEqual([...(await portalsOfHome(by, home.id))[0].missing].sort(), ["agentPhone", "energyRating"]);
});
