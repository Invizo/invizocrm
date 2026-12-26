import assert from "node:assert/strict";
import { test } from "node:test";
import { assertKnownDatabase, checkDatabaseVersion, compareMigrations } from "./version";
import { closeDb } from "@/lib/db";

test("a database from a newer release is refused by name", () => {
  const state = compareMigrations(["1_base", "2_next"], ["1_base"]);
  assert.throws(() => assertKnownDatabase(state), /newer InvizoCRM \(2_next\)/);
});

test("a database that still needs an update names the command", () => {
  assert.throws(() => assertKnownDatabase(compareMigrations(["1_base"], ["1_base", "2_next"])), /pnpm db:deploy/);
});

test("the current database is accepted", async () => {
  await checkDatabaseVersion();
  await closeDb();
});
