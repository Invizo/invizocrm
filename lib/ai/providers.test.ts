import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb } from "@/lib/db";
import { makePerson, makeWorkspace, removeWorkspaces } from "../../tests/support/people";
import * as ai from "./providers";

let workspaceId: string;
let otherId: string;
let adminId: string;

const row = { id: "p", name: "One", baseUrl: null, model: "m" };

before(async () => {
  workspaceId = await makeWorkspace("Providers");
  otherId = await makeWorkspace("Providers other");
  adminId = await makePerson(workspaceId, "ADMIN");
});

after(async () => {
  await removeWorkspaces(workspaceId, otherId);
  await closeDb();
});

test("providers are used in the workspace's order, each with its own key and defaults", async () => {
  const claude = await ai.addProvider(workspaceId, { kind: "anthropic", model: "claude-opus-5-6", apiKey: "ant-1234567890" });
  const own = await ai.addProvider(workspaceId, {
    kind: "other",
    name: "Own server",
    baseUrl: "http://10.0.0.5:8000/v1/",
    model: "local",
    apiKey: "own-1234567890",
  });
  assert.deepEqual(await ai.readyProviders(workspaceId), [], "nothing is sent before an admin agreed");
  await ai.setAiConsent(workspaceId, adminId, true);
  assert.equal(await ai.aiConsent(workspaceId), true);

  await ai.orderProviders(workspaceId, [own]);
  const ready = await ai.readyProviders(workspaceId);
  assert.deepEqual(
    ready.map((p) => [p.id, p.name, p.apiKey, p.model, p.baseUrl]),
    [
      [own, "Own server", "own-1234567890", "local", "http://10.0.0.5:8000/v1"],
      [claude, "Anthropic", "ant-1234567890", "claude-opus-5-6", "https://api.anthropic.com"],
    ],
  );

  await ai.setAiConsent(workspaceId, adminId, false);
  assert.deepEqual(await ai.readyProviders(workspaceId), [], "taking the agreement back stops everything");
});

test("the key is stored encrypted and never listed", async () => {
  const stored = await systemDb().aiProvider.findMany({ where: { workspaceId } });
  assert.ok(stored.every((p) => !p.keyEncrypted.includes("1234567890")));
  const listed = JSON.stringify(await ai.listProviders(workspaceId));
  assert.ok(!listed.includes("1234567890") && !listed.includes("keyEncrypted"));
});

test("a stored key does not travel to another address", async () => {
  const own = (await ai.listProviders(workspaceId)).find((p) => p.kind === "other")!;
  const moved = { kind: "other" as const, name: "Own server", baseUrl: "https://elsewhere.example/v1", model: "local" };
  await assert.rejects(ai.changeProvider(workspaceId, own.id, moved), /key/i);
  await ai.changeProvider(workspaceId, own.id, { ...moved, apiKey: "new-1234567890" });
  await ai.changeProvider(workspaceId, own.id, { ...moved, model: "bigger" });
  await assert.rejects(ai.changeProvider(workspaceId, own.id, { ...moved, baseUrl: "ftp://elsewhere.example" }), /address/i);
});

test("another workspace cannot change or remove it", async () => {
  const [first] = await ai.listProviders(workspaceId);
  await assert.rejects(ai.removeProvider(otherId, first.id), /not found/);
  await ai.removeProvider(workspaceId, first.id);
  assert.equal((await ai.listProviders(workspaceId)).length, 1);
});

test("an unknown kind, an unreadable key or a missing address leaves the provider out", async () => {
  const { encrypt } = await import("@/lib/security/encrypt");
  const key = encrypt("abc-1234567890", "ai-provider");
  assert.equal(ai.toProvider({ ...row, kind: "unknown", keyEncrypted: key }), null);
  assert.equal(ai.toProvider({ ...row, kind: "openai", keyEncrypted: "broken" }), null);
  assert.equal(ai.toProvider({ ...row, kind: "other", keyEncrypted: key }), null);
  assert.equal(ai.toProvider({ ...row, kind: "openai", keyEncrypted: key })?.apiKey, "abc-1234567890");
});
