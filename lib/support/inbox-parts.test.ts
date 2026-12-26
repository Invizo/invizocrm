import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { boldEdit, linkEdit, listEdit } from "@/components/invizo/support/composer-format";
import { systemDb } from "@/lib/db";
import { keepImage, MAX_ATTACHMENT_BYTES, readReplyPost, type Storage } from "@/lib/support/attachments";
import { inboxFilterChoices } from "@/lib/support/inbox-filters";
import { supportPermissions } from "@/lib/support/permissions";
import { scopeOf } from "@/lib/support/tenant";
import { inboxPulse, markColleagueTyping, TYPING_TTL_MS } from "@/lib/support/typing";
import { contextOf, makePerson, makeRole } from "@/tests/support/people";
import { supportWorld } from "@/tests/support/support";

let world: Awaited<ReturnType<typeof supportWorld>>;
before(async () => void (world = await supportWorld("Inbox parts")));
after(() => world.cleanup());

test("the format buttons change only the chosen words and leave the cursor where writing goes on", () => {
  const text = "See the garden first";
  assert.deepEqual(boldEdit(text, 8, 14), { text: "See the **garden** first", from: 10, to: 16 });
  assert.deepEqual(boldEdit("", 0, 0), { text: "****", from: 2, to: 2 });
  assert.equal(listEdit("Bring:\nID\n- keys", 7, 16).text, "Bring:\n- ID\n- keys", "a line that is an item already stays one");
  const link = linkEdit(text, 8, 14, "link");
  assert.equal(link.text, "See the [garden](https://) first");
  assert.equal(link.text.slice(link.from, link.to), "https://", "the address is selected, ready to be replaced");
  assert.equal(linkEdit("", 0, 0, "link").text, "[link](https://)");
});

test("colleagues see who is writing a reply, the writer does not, and it ends by itself", async () => {
  const [mina, omar] = [await world.member("Mina Holt", "agent"), await world.member("Omar Reyes", "agent")];
  const ticketId = await world.ticket(mina);
  const scope = scopeOf(world.tenant);
  await markColleagueTyping(world.workspaceId, ticketId, mina);
  assert.equal((await inboxPulse(scope, ticketId, omar)).colleague, "Mina Holt");
  assert.equal((await inboxPulse(scope, ticketId, mina)).colleague, null);
  assert.equal((await inboxPulse(scope, ticketId, omar)).typing, false, "a colleague is not the visitor");
  assert.equal((await inboxPulse(scope, ticketId, omar, new Date(Date.now() + TYPING_TTL_MS + 1))).colleague, null);
});

test("the filters offer what the conversations have, and only properties and people this member may see", async () => {
  const db = systemDb();
  const property = async (name: string) =>
    (await db.property.create({ data: { workspaceId: world.workspaceId, name, currency: "GBP" } })).id;
  const harbour = await property("14 Harbour Street");
  await property("Never asked about");
  const ticketId = await world.ticket(null, { tags: ["mortgage", "viewing"] });
  await db.supportTicket.update({ where: { id: ticketId }, data: { propertyId: harbour } });

  const choices = async (role: string, level: "agent" | "junior") => {
    const roleIds = role ? [await makeRole(world.workspaceId, role)] : [];
    const person = await makePerson(world.workspaceId, "REGULAR", { name: `Filter ${level}`, supportLevel: level, roleIds });
    return inboxFilterChoices(await contextOf(person, world.workspaceId), scopeOf(world.tenant), supportPermissions(level));
  };
  const agent = await choices("Team lead", "agent");
  assert.deepEqual(agent.properties, [{ id: harbour, name: "14 Harbour Street" }]);
  assert.deepEqual(agent.tags, ["mortgage", "viewing"]);
  assert.ok(agent.people.some(({ name }) => name === "Filter agent"));
  const junior = await choices("", "junior");
  assert.deepEqual(junior.properties, [], "no property names for someone who may not open properties");
  assert.deepEqual(junior.people, [], "a junior is not shown who has how much to do");
});

test("a reply can carry a picture, checked by its content", async () => {
  const kept = new Map<string, string>();
  const storage: Storage = { put: async (key, _bytes, type) => void kept.set(key, type), get: async () => null };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const good = await keepImage(world.tenant, { name: "plan.png", bytes: png }, storage);
  assert.ok("kept" in good && kept.get(good.kept.key) === "image/png");
  const bad = await keepImage(
    world.tenant,
    { name: "plan.png", bytes: new TextEncoder().encode("<svg onload=alert(1)>") },
    storage,
  );
  assert.ok("reason" in bad);
  assert.equal(kept.size, 1);

  const form = new FormData();
  form.set("reply", JSON.stringify({ websiteId: 1, kind: "reply", body: "" }));
  form.set("file", new File([png], "plan.png", { type: "image/png" }));
  const built = new Request("http://x/", { method: "POST", body: form });
  const headers = { "content-type": built.headers.get("content-type") ?? "" };
  const body = await built.arrayBuffer();
  const post = await readReplyPost(
    new Request("http://x/", { method: "POST", headers: { ...headers, "content-length": String(body.byteLength) }, body }),
  );
  assert.equal(post?.file?.name, "plan.png");
  assert.deepEqual(post?.reply, { websiteId: 1, kind: "reply", body: "" });
  const huge = await readReplyPost(
    new Request("http://x/", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(MAX_ATTACHMENT_BYTES * 2) },
      body: "x",
    }),
  );
  assert.equal(huge, null);
});
